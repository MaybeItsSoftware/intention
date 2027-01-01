// account.js — the optional account, and keeping the block list in step with it.
//
// Background context only. Firebase is used through its REST endpoints: no SDK
// and no remote code, so the extension's CSP is untouched. Signed out, nothing
// here makes a request or changes anything.
//
// The rules of the merge are in sync-merge.js. This file moves documents about
// and applies what that decides. Two things it must never do: loosen a rule on
// this device except through the pendingChanges queue, and remove a rule
// because the account was signed out of or deleted.

// All public identifiers. An empty client ID hides that sign-in button, so a
// build never offers a provider that has not been set up.
const ACCOUNT_CONFIG = {
  apiKey: 'AIzaSyCwpEt7CkwwGtLbIuFVV9TqT1iXKYyixls',
  projectId: 'intention-app-mis',
  // Where an email sign-in link points. The app only reads the code out of it.
  emailContinueUrl: 'https://intention-app-mis.firebaseapp.com/',
  // OAuth client of type "Web application". Browsers and Android.
  googleWebClientId: '665816153671-br8dava2otrcgq1gla07avdd72pkmib6.apps.googleusercontent.com',
  // OAuth client of type "iOS". The iPhone and Mac apps.
  googleIosClientId: '665816153671-ir5n4dr2v09oqua7j4nscc9qbjtk4j1h.apps.googleusercontent.com',
  // Sign in with Apple Services ID. Browsers and Android; the Apple apps use
  // the system sheet and need only the capability.
  appleServiceId: 'uk.co.maybeitssoftware.intention.signin',
  appleReturnUrl: 'https://intention-app-mis.firebaseapp.com/apple-return.html'
};

const ACCOUNT_IDENTITY_URL = 'https://identitytoolkit.googleapis.com';
const ACCOUNT_TOKEN_URL = 'https://securetoken.googleapis.com/v1/token';
const ACCOUNT_ALARM = 'account-sync';
const ACCOUNT_SYNC_PERIOD_MINUTES = 15;
const ACCOUNT_RECENT_SIGN_IN_MS = 4 * 60000;
const ACCOUNT_MAX_DOC_CHARS = 200000;
const ACCOUNT_TIMEOUT_MS = 15000;
// Refresh-token answers that mean the account or the session is gone.
const ACCOUNT_GONE_RE = /TOKEN_EXPIRED|USER_NOT_FOUND|USER_DISABLED|INVALID_REFRESH_TOKEN|INVALID_GRANT/;

function accountPlatform() {
  if (typeof AndroidInterface !== 'undefined') return 'android';
  return typeof IS_APPLE_BUILD !== 'undefined' && IS_APPLE_BUILD ? 'apple' : 'other';
}

// Not in the Safari extension: the app it ships in holds the account, and the
// extension takes the list from the app through the App Group.
function accountSupported() {
  return !(accountPlatform() === 'apple' && hasNativeMessaging());
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function accountRequest(url, { method = 'POST', body, form, token } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    payload = new URLSearchParams(form).toString();
  } else if (body) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ACCOUNT_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(url, { method, headers, body: payload, signal: controller.signal });
  } catch (e) {
    const offline = new Error('No connection.');
    offline.offline = true;
    throw offline;
  } finally {
    clearTimeout(timer);
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error((json.error && json.error.message) || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = (json.error && json.error.status) || '';
    throw error;
  }
  return json;
}

function accountIdentity(path, body, version = 'v1') {
  return accountRequest(`${ACCOUNT_IDENTITY_URL}/${version}/${path}?key=${ACCOUNT_CONFIG.apiKey}`, { body });
}

function accountDocUrl(uid) {
  return `https://firestore.googleapis.com/v1/projects/${ACCOUNT_CONFIG.projectId}` +
    `/databases/(default)/documents/users/${encodeURIComponent(uid)}/sync/config`;
}

// null when the account holds nothing.
async function accountReadDoc(uid, token) {
  let doc;
  try {
    doc = await accountRequest(accountDocUrl(uid), { method: 'GET', token });
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
  const fields = doc.fields || {};
  const version = Number(fields.v && fields.v.integerValue);
  // Written by a newer Intention: leave it alone rather than rewrite it.
  if (version > 1) throw new Error('Update Intention to keep syncing.');
  let data;
  try {
    data = JSON.parse(fields.data.stringValue);
  } catch (e) {
    data = {};
  }
  return { data, updateTime: doc.updateTime };
}

// Writes only if the document is still the one that was read.
async function accountWriteDoc(uid, token, data, updateTime) {
  const text = JSON.stringify(data);
  if (text.length > ACCOUNT_MAX_DOC_CHARS) throw new Error('Your list is too large to sync.');
  const precondition = updateTime
    ? `currentDocument.updateTime=${encodeURIComponent(updateTime)}`
    : 'currentDocument.exists=false';
  await accountRequest(`${accountDocUrl(uid)}?${precondition}`, {
    method: 'PATCH',
    token,
    body: { fields: { v: { integerValue: '1' }, data: { stringValue: text } } }
  });
}

function accountWriteConflict(e) {
  return e.status === 409 || e.code === 'FAILED_PRECONDITION' || e.code === 'ABORTED';
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

// Sign-in, sign-out, delete and sync never overlap.
let accountQueue = Promise.resolve();
function accountSerial(work) {
  const run = accountQueue.then(work, work);
  accountQueue = run.then(() => {}, () => {});
  return run;
}

// Whether config writes are worth syncing, so a signed-out install does no work.
let accountSignedIn = false;

async function accountGet() {
  const { account = null } = await getStorage(['account']);
  accountSignedIn = !!account;
  return account;
}

async function accountSave(account) {
  accountSignedIn = !!account;
  await setStorage({ account });
}

function accountSession(result, provider) {
  return {
    uid: result.localId,
    email: typeof result.email === 'string' ? result.email : '',
    provider,
    idToken: result.idToken,
    refreshToken: result.refreshToken,
    expiresAt: Date.now() + (Number(result.expiresIn) || 3600) * 1000,
    authTime: Date.now()
  };
}

// Forgets the account on this device. Rules are not touched, and loosenings
// that were waiting because another device asked for them are dropped: leaving
// an account must never be the thing that lets one through.
async function accountForget() {
  accountSignedIn = false;
  await mutateStorage('pendingChanges', (current) =>
    (Array.isArray(current) ? current : []).filter(p => !(p && p.changeType === 'sync_loosen')), []);
  await setStorage({ account: null, accountSync: null, accountEmail: '' });
}

async function accountToken() {
  const account = await accountGet();
  if (!account) return null;
  if (account.expiresAt - Date.now() > 60000) return account.idToken;
  let result;
  try {
    result = await accountRequest(`${ACCOUNT_TOKEN_URL}?key=${ACCOUNT_CONFIG.apiKey}`, {
      form: { grant_type: 'refresh_token', refresh_token: account.refreshToken }
    });
  } catch (e) {
    if (ACCOUNT_GONE_RE.test(e.message)) {
      await accountForget();
      return null;
    }
    throw e;
  }
  await accountSave({
    ...account,
    idToken: result.id_token,
    refreshToken: result.refresh_token,
    expiresAt: Date.now() + (Number(result.expires_in) || 3600) * 1000
  });
  return result.id_token;
}

// A link pasted from the sign-in email, however the mail app wrapped it.
function parseEmailLink(text) {
  let value = String(text || '').trim();
  for (let depth = 0; depth < 4 && value; depth++) {
    let url;
    try {
      url = new URL(value);
    } catch (e) {
      return '';
    }
    const code = url.searchParams.get('oobCode');
    if (code) return code;
    value = url.searchParams.get('link') || url.searchParams.get('deep_link_id') ||
      url.searchParams.get('q') || url.searchParams.get('url') || '';
  }
  return '';
}

// credential: { provider: 'google.com' | 'apple.com', idToken, nonce? }
//          or { provider: 'password', link }  (an emailed link; no passwords)
async function accountExchange(credential) {
  if (!credential || typeof credential !== 'object') throw new Error('Sign-in did not finish.');
  if (credential.provider === 'password') {
    const { accountEmail = '' } = await getStorage(['accountEmail']);
    const oobCode = parseEmailLink(credential.link);
    if (!accountEmail) throw new Error('Send yourself a new link first.');
    if (!oobCode) throw new Error('That is not the sign-in link.');
    return accountIdentity('accounts:signInWithEmailLink', { email: accountEmail, oobCode });
  }
  if (credential.provider !== 'google.com' && credential.provider !== 'apple.com') {
    throw new Error('Unknown sign-in.');
  }
  const post = new URLSearchParams({ id_token: String(credential.idToken || ''), providerId: credential.provider });
  if (credential.nonce) post.set('nonce', credential.nonce);
  const result = await accountIdentity('accounts:signInWithIdp', {
    requestUri: 'http://localhost',
    postBody: post.toString(),
    returnSecureToken: true
  });
  if (result.needConfirmation || !result.idToken) {
    throw new Error('Sign in the way you did the first time.');
  }
  return result;
}

async function accountSendLink(email) {
  const clean = String(email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw new Error('Enter your email address.');
  await accountIdentity('accounts:sendOobCode', {
    requestType: 'EMAIL_SIGNIN',
    email: clean,
    continueUrl: ACCOUNT_CONFIG.emailContinueUrl,
    canHandleCodeInApp: true
  });
  await setStorage({ accountEmail: clean });
}

async function accountSignIn(credential) {
  const result = await accountExchange(credential);
  const previous = await accountGet();
  if (previous && previous.uid !== result.localId) await accountForget();
  await accountSave(accountSession(result, credential.provider));
  await setStorage({ accountEmail: '' });
  accountEnsureAlarm();
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

const ACCOUNT_SYNC_READ = [...SYNC_STORAGE_KEYS, 'pendingChanges'];

function accountSameDoc(a, b) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => syncEqual(a[k], b[k]));
}

// The rules of one target, as a removal saw them. A renamed app is the same app.
function accountUnitValues(flat, unit) {
  const out = {};
  for (const key of Object.keys(flat).sort()) {
    if (syncUnit(key) === unit && !key.endsWith('|label')) out[key] = flat[key];
  }
  return out;
}

// Whether what a queued sync loosening was asked against still stands here. A
// change made on this device since then is the newer word, and cancels it.
function accountPendingStillApplies(change, flat) {
  if (!change || !change.key) return false;
  return change.remove
    ? syncEqual(accountUnitValues(flat, change.key), change.from)
    : syncEqual(flat[change.key], change.from);
}

function accountPendingStillWanted(change, cloud) {
  return change.remove ? cloud[`${change.key}|blocked`] !== true : syncEqual(cloud[change.key], change.to);
}

async function accountQueueLoosenings(queue, flat, cloud, now = Date.now()) {
  const { leaveDelayMinutes } = await getStorage(['leaveDelayMinutes']);
  await mutateStorage('pendingChanges', (current) => {
    const list = (Array.isArray(current) ? current : []).filter(p => !(p && p.changeType === 'sync_loosen') ||
      (accountPendingStillApplies(p.newValue, flat) && accountPendingStillWanted(p.newValue, cloud)));
    for (const item of queue) {
      const change = item.remove
        ? { key: item.key, remove: true, from: accountUnitValues(flat, item.key) }
        : { key: item.key, from: item.from, to: item.to };
      const at = list.findIndex(p => p && p.changeType === 'sync_loosen' && p.domain === change.key);
      // Already waiting for the same thing: keep its time, don't restart it.
      if (at >= 0 && syncEqual(list[at].newValue.to, change.to)) continue;
      let effectiveAt = nextDayStart(now);
      // The same rule as a local request: a shorter wait on leaving waits out
      // the longer one.
      if (change.key === 'set:leaveDelayMinutes') {
        effectiveAt = Math.max(effectiveAt, now + normalizeLeaveDelay(leaveDelayMinutes) * 60000);
      }
      const entry = { changeType: 'sync_loosen', domain: change.key, newValue: change, requestedAt: now, effectiveAt };
      if (at >= 0) list[at] = entry;
      else list.push(entry);
    }
    return list;
  }, []);
}

// applySettingChange's 'sync_loosen' branch: a queued loosening coming due.
async function accountApplyPending(change) {
  const stored = await getStorage(SYNC_STORAGE_KEYS);
  const platform = accountPlatform();
  const { flat } = syncFlatten(stored, platform);
  if (!accountPendingStillApplies(change, flat)) return null;
  if (change.remove) {
    const target = change.key.replace(/^(site:|app:android:|app:ios:)/, '');
    return applySettingChange({ changeType: change.key.startsWith('app:') ? 'remove_app' : 'remove', domain: target });
  }
  const write = syncApply(stored, { ...flat, [change.key]: change.to }, platform);
  await setStorage(write);
  await syncBlockingRules();
  return { changeType: 'sync_loosen', domain: change.key };
}

async function accountSyncOnce(account, token) {
  const platform = accountPlatform();
  const { accountSync = null } = await getStorage(['accountSync']);
  const base = accountSync && accountSync.uid === account.uid ? accountSync.base : null;
  const doc = await accountReadDoc(account.uid, token);
  if (!doc) {
    // Synced before and now gone: deleted from another device. Don't put it
    // back. And never create a document for an account that no longer exists.
    let alive = !base;
    if (alive) {
      try {
        await accountIdentity('accounts:lookup', { idToken: token });
      } catch (e) {
        if (!ACCOUNT_GONE_RE.test(e.message)) throw e;
        alive = false;
      }
    }
    if (!alive) {
      await accountForget();
      return;
    }
  }
  const remote = syncCleanRemote(doc ? doc.data : {}, platform);

  // From here to the local write there is nothing but storage, so an edit made
  // while the request was in flight is read rather than written over.
  const stored = await getStorage(ACCOUNT_SYNC_READ);
  const { flat, explicit } = syncFlatten(stored, platform);
  const merged = syncMerge({ local: flat, explicit, remote, base, platform });
  const write = syncApply(stored, merged.local, platform);
  const after = syncFlatten({ ...stored, ...write }, platform).flat;
  if (Object.keys(write).length) {
    // A tightening from elsewhere also retires a raise queued here before it.
    await dropSupersededRaises(write);
    await setStorage(write);
    await syncBlockingRules();
    if (write.blockedDomains) {
      const before = stored.blockedDomains || [];
      await gateOpenTabs(write.blockedDomains.filter(d => !before.includes(d)));
    }
  }
  await accountQueueLoosenings(merged.queue, after, merged.cloud);
  if (!doc || !accountSameDoc(merged.cloud, doc.data)) {
    await accountWriteDoc(account.uid, token, merged.cloud, doc && doc.updateTime);
  }
  await setStorage({
    accountSync: { uid: account.uid, base: { local: after, remote: merged.cloud }, at: Date.now(), error: '' }
  });
}

async function accountSyncRun() {
  if (!accountSupported()) return;
  const account = await accountGet();
  // Nothing before setup is finished: the wizard writes the lists whole, and a
  // half-written list must not be read as removals.
  const { setupComplete = false } = await getStorage(['setupComplete']);
  if (!account || account.deleting || !setupComplete) return;
  try {
    const token = await accountToken();
    if (!token) return;
    for (let attempt = 0; ; attempt++) {
      try {
        await accountSyncOnce(account, token);
        return;
      } catch (e) {
        if (attempt >= 2 || !accountWriteConflict(e)) throw e;
      }
    }
  } catch (e) {
    console.warn('[Intention] sync:', e.message);
    if (!(await accountGet())) return;
    await mutateStorage('accountSync', (current) => ({
      ...(current || { uid: account.uid, base: null }),
      error: e.offline ? 'No connection. Will try again.' : 'Sync failed. Will try again.'
    }), null);
  }
}

function syncAccountNow() {
  return accountSerial(accountSyncRun);
}

let accountSyncTimer = null;

// Called by setStorage with every write.
function accountConfigWritten(written) {
  if (!accountSignedIn || accountSyncTimer !== null) return;
  if (!SYNC_STORAGE_KEYS.some(k => k in written)) return;
  accountSyncTimer = setTimeout(() => {
    accountSyncTimer = null;
    syncAccountNow().catch(e => console.warn('[Intention] sync:', e.message));
  }, 2000);
}

let accountInterval = null;

function accountEnsureAlarm() {
  if (!accountSignedIn) return;
  // Android's alarm shim only does one-shot alarms, and they are shared with
  // session check-ins. Its background page lives as long as the process, so a
  // timer does; signed out, the sync it runs returns at once.
  if (accountPlatform() === 'android') {
    if (accountInterval === null && typeof setInterval === 'function') {
      accountInterval = setInterval(() => {
        syncAccountNow().catch(e => console.warn('[Intention] sync:', e.message));
      }, ACCOUNT_SYNC_PERIOD_MINUTES * 60000);
    }
    return;
  }
  chrome.alarms.create(ACCOUNT_ALARM, { periodInMinutes: ACCOUNT_SYNC_PERIOD_MINUTES });
}

// Runs each time the background starts, which for a service worker is often.
async function accountStart() {
  if (!accountSupported() || !(await accountGet())) return;
  accountEnsureAlarm();
  const { accountSync = null } = await getStorage(['accountSync']);
  if (accountSync && Date.now() - accountSync.at < 5 * 60000) return;
  await syncAccountNow();
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

// Removes the synced copy and the sign-in itself. The device keeps its rules.
async function accountDelete(credential) {
  let account = await accountGet();
  if (!account) return { ok: true };
  let appleRevoked = null;
  if (credential) {
    const result = await accountExchange(credential);
    if (result.localId !== account.uid) {
      // Signed in as somebody else. Don't leave a stray account behind.
      if (result.isNewUser) await accountIdentity('accounts:delete', { idToken: result.idToken });
      throw new Error('That is a different account.');
    }
    account = { ...accountSession(result, account.provider), deleting: account.deleting };
    await accountSave(account);
    if (account.provider === 'apple.com' && credential.authCode) {
      // Apple requires the grant to be revoked with the account.
      try {
        await accountIdentity('accounts:revokeToken', {
          providerId: 'apple.com', tokenType: 'CODE', token: credential.authCode, idToken: result.idToken
        }, 'v2');
        appleRevoked = true;
      } catch (e) {
        console.warn('[Intention] Apple token revocation:', e.message);
        appleRevoked = false;
      }
    }
  } else if (account.provider === 'apple.com' || Date.now() - account.authTime > ACCOUNT_RECENT_SIGN_IN_MS) {
    // Firebase only deletes a freshly signed-in account, and checking first
    // means the data is never removed with the account left behind.
    return { needsSignIn: true, provider: account.provider };
  }
  const token = await accountToken();
  if (!token) return { ok: true };
  await accountSave({ ...account, deleting: true });
  try {
    await accountRequest(accountDocUrl(account.uid), { method: 'DELETE', token });
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  await accountIdentity('accounts:delete', { idToken: token });
  await accountForget();
  return { ok: true, appleRevoked };
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

async function accountState() {
  const account = await accountGet();
  const { accountSync = null, accountEmail = '' } = await getStorage(['accountSync', 'accountEmail']);
  return {
    supported: accountSupported(),
    signedIn: !!account,
    email: account ? account.email : '',
    provider: account ? account.provider : '',
    pendingEmail: account ? '' : accountEmail,
    syncedAt: (accountSync && accountSync.at) || 0,
    error: (accountSync && accountSync.error) || (account && account.deleting ? 'Deleting did not finish.' : ''),
    config: {
      googleWebClientId: ACCOUNT_CONFIG.googleWebClientId,
      googleIosClientId: ACCOUNT_CONFIG.googleIosClientId,
      appleServiceId: ACCOUNT_CONFIG.appleServiceId,
      appleReturnUrl: ACCOUNT_CONFIG.appleReturnUrl
    }
  };
}

async function accountMessage(message) {
  if (!accountSupported()) return { ...(await accountState()), error: 'Not available here.' };
  try {
    let extra = {};
    switch (message.action) {
      case 'accountState':
        break;
      case 'accountSendLink':
        await accountSendLink(message.email);
        break;
      case 'accountSignIn':
        await accountSerial(() => accountSignIn(message.credential));
        await syncAccountNow();
        break;
      case 'accountSync':
        await syncAccountNow();
        break;
      case 'accountSignOut':
        await accountSerial(accountForget);
        break;
      case 'accountDelete':
        extra = await accountSerial(() => accountDelete(message.credential));
        break;
      default:
        return { error: 'Unknown action' };
    }
    return { ...(await accountState()), ...extra };
  } catch (e) {
    return { ...(await accountState()), error: accountErrorText(e) };
  }
}

function accountErrorText(e) {
  const message = (e && e.message) || '';
  if (e && e.offline) return 'No connection.';
  if (/OPERATION_NOT_ALLOWED/.test(message)) return 'That sign-in is not switched on yet.';
  if (/INVALID_OOB_CODE|EXPIRED_OOB_CODE/.test(message)) return 'That link has expired. Send a new one.';
  if (/INVALID_EMAIL/.test(message)) return 'That is not the address the link was sent to.';
  if (/TOO_MANY_ATTEMPTS|QUOTA_EXCEEDED/.test(message)) return 'Too many tries. Wait a while.';
  // Ours are sentences; a server code is not worth showing.
  return /^[A-Z_]+/.test(message) && !/\s[a-z]/.test(message) ? 'That did not work. Try again.' : message;
}
