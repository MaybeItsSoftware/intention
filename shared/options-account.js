// options-account.js — the Account card: signing in, out, and deleting.
//
// Signing in happens here because it needs a window: the browser's own sign-in
// window in the extensions, and `window.intentionAuth` (the platform's sheet or
// the system browser, never the web view) in the apps. What comes back is
// handed to the background, which holds the session (account.js).

let accountView = null;
// Set while "Delete account" is waiting for a fresh sign-in.
let accountDeleting = false;
let accountShownSync = 0;

function accountNative() {
  return window.intentionAuth || null;
}

function accountRandom() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return accountBase64Url(bytes);
}

function accountBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function accountSha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

async function accountSha256Hex(text) {
  return [...await accountSha256(text)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function accountCanWebFlow() {
  return typeof chrome !== 'undefined' && !!(chrome.identity && chrome.identity.launchWebAuthFlow);
}

function accountProviders(config) {
  const native = accountNative();
  if (native && native.platform === 'apple') {
    return { apple: true, google: !!config.googleIosClientId };
  }
  if (native) return { apple: !!config.appleServiceId, google: !!config.googleWebClientId };
  return {
    apple: accountCanWebFlow() && !!config.appleServiceId,
    google: accountCanWebFlow() && !!config.googleWebClientId
  };
}

function accountNativeCall(method, args) {
  return new Promise((resolve, reject) => {
    accountNative()[method](args, (result) => {
      if (result && !result.error) resolve(result);
      else reject(new Error((result && result.error) || 'Sign-in did not finish.'));
    });
  });
}

// The extension's own redirect address, and the parameters that come back on it.
async function accountWebFlow(url) {
  const done = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url, interactive: true }, (result) => {
      if (chrome.runtime.lastError || !result) reject(new Error('Sign-in did not finish.'));
      else resolve(result);
    });
  });
  return accountRedirectParams(done);
}

function accountRedirectParams(url) {
  const parsed = new URL(url);
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  for (const [k, v] of parsed.searchParams) if (!params.has(k)) params.set(k, v);
  return params;
}

async function accountAppleCredential(config) {
  const nonce = accountRandom();
  const hashed = await accountSha256Hex(nonce);
  const native = accountNative();
  if (native && native.platform === 'apple') {
    const result = await accountNativeCall('apple', { nonce: hashed });
    return { provider: 'apple.com', idToken: result.idToken, nonce, authCode: result.authCode };
  }
  const to = native ? 'intention://auth' : chrome.identity.getRedirectURL();
  // Apple returns only to a web address, so a small page on our own domain
  // passes the answer on to `to` (hosting/public/apple-return.html).
  const state = accountBase64Url(new TextEncoder().encode(JSON.stringify({ to, n: accountRandom() })));
  const url = 'https://appleid.apple.com/auth/authorize?' + new URLSearchParams({
    client_id: config.appleServiceId,
    redirect_uri: config.appleReturnUrl,
    response_type: 'code id_token',
    response_mode: 'fragment',
    state,
    nonce: hashed
  }).toString().replace(/\+/g, '%20');
  const params = native
    ? accountRedirectParams((await accountNativeCall('webAuth', { url, scheme: 'intention' })).url)
    : await accountWebFlow(url);
  if (params.get('state') !== state || !params.get('id_token')) throw new Error('Sign-in did not finish.');
  return { provider: 'apple.com', idToken: params.get('id_token'), nonce, authCode: params.get('code') || '' };
}

async function accountGoogleCredential(config) {
  const native = accountNative();
  if (native && native.platform === 'android') {
    const result = await accountNativeCall('google', { serverClientId: config.googleWebClientId });
    return { provider: 'google.com', idToken: result.idToken };
  }
  if (native) return accountGoogleInSystemBrowser(config.googleIosClientId);
  const state = accountRandom();
  const nonce = accountRandom();
  const params = await accountWebFlow('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: config.googleWebClientId,
    redirect_uri: chrome.identity.getRedirectURL(),
    response_type: 'id_token',
    scope: 'openid email',
    prompt: 'select_account',
    state,
    nonce
  }));
  if (params.get('state') !== state || !params.get('id_token')) throw new Error('Sign-in did not finish.');
  return { provider: 'google.com', idToken: params.get('id_token') };
}

// iPhone and Mac: Google's installed-app flow with PKCE, in the system's
// authentication session.
async function accountGoogleInSystemBrowser(clientId) {
  const scheme = clientId.split('.').reverse().join('.');
  const redirect = `${scheme}:/oauth2redirect`;
  const verifier = accountRandom();
  const state = accountRandom();
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'openid email',
    state,
    code_challenge: accountBase64Url(await accountSha256(verifier)),
    code_challenge_method: 'S256'
  });
  const back = await accountNativeCall('webAuth', { url, scheme });
  const params = accountRedirectParams(back.url);
  if (params.get('state') !== state || !params.get('code')) throw new Error('Sign-in did not finish.');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId, code: params.get('code'), code_verifier: verifier,
      redirect_uri: redirect, grant_type: 'authorization_code'
    }).toString()
  });
  const json = await response.json().catch(() => ({}));
  if (!json.id_token) throw new Error('Sign-in did not finish.');
  return { provider: 'google.com', idToken: json.id_token };
}

function accountShow(id, on) {
  const el = document.getElementById(id);
  if (el) el.hidden = !on;
}

// Android puts Google above Apple; iOS, Mac and browsers keep Apple first.
function accountOrderButtons() {
  const stack = document.getElementById('account-signin-stack');
  const apple = document.getElementById('account-apple-btn');
  const google = document.getElementById('account-google-btn');
  if (!stack || !apple || !google) return;
  const native = accountNative();
  const googleFirst = !!(native && native.platform === 'android');
  const first = googleFirst ? google : apple;
  const second = googleFirst ? apple : google;
  if (first.nextElementSibling !== second) {
    stack.insertBefore(first, second);
  }
}

function renderAccount(state) {
  const card = document.getElementById('account-card');
  if (!card || !state || !state.supported) {
    if (card) card.hidden = true;
    return;
  }
  accountView = state;
  card.hidden = false;
  accountOrderButtons();
  const providers = accountProviders(state.config);
  accountShow('account-out', !state.signedIn);
  accountShow('account-in', state.signedIn);
  accountShow('account-google-btn', providers.google);
  accountShow('account-apple-btn', providers.apple);
  accountShow('account-mark-apple', state.signedIn && state.provider === 'apple.com');
  accountShow('account-mark-google', state.signedIn && state.provider === 'google.com');
  accountShow('account-mark-password', state.signedIn && state.provider === 'password');
  const emailOpen = !state.signedIn || (accountDeleting && state.provider === 'password');
  if (!emailOpen) {
    accountShow('account-email-form', false);
    accountShow('account-link-form', false);
  } else if (state.pendingEmail) {
    accountShow('account-email-form', false);
    accountShow('account-link-form', true);
  }
  document.getElementById('account-who').textContent = state.email ||
    (state.provider === 'apple.com' ? 'Signed in with Apple' : 'Signed in');
  setStatus('account-status', state.error || '', state.error ? 'error' : '');
}

async function accountSend(message) {
  const state = await sendBg(message);
  // A tab that outlived an update gets no answer.
  if (!state) return null;
  renderAccount(state);
  if (state.signedIn && state.syncedAt && state.syncedAt !== accountShownSync) {
    accountShownSync = state.syncedAt;
    await refreshAfterSync();
  }
  return state;
}

// The lists may have changed underneath the page.
async function refreshAfterSync() {
  const fresh = await getConfig();
  if (!fresh) return;
  renderDomains(fresh.blockedDomains || [], fresh.domainLimits || {}, fresh.serviceReasons || {});
  if (HAS_APP_BLOCKING) {
    renderApps(fresh.blockedApps || [], fresh.appLimits || {}, fresh.appLabels || {}, fresh.serviceReasons || {});
  }
  renderPendingChanges(fresh);
  renderReasonFreeMinutes(fresh);
  renderGateCard(fresh);
}

async function accountRun(work) {
  const buttons = [...document.querySelectorAll('#account-card button')];
  buttons.forEach(b => { b.disabled = true; });
  try {
    await work();
  } catch (e) {
    setStatus('account-status', e.message || 'That did not work. Try again.', 'error');
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
}

// One finished sign-in, whether it is to sign in or to confirm a deletion.
async function accountUse(credential) {
  if (!accountDeleting) {
    await accountSend({ action: 'accountSignIn', credential });
    return;
  }
  const state = await accountSend({ action: 'accountDelete', credential });
  accountDeleting = false;
  if (state && !state.signedIn) {
    accountShow('account-email-form', false);
    accountShow('account-link-form', false);
    setStatus('account-status', state.appleRevoked === false
      ? 'Deleted. Remove Intention under your Apple Account’s sign-in settings too.'
      : 'Account deleted.', state.appleRevoked === false ? 'error' : 'success');
  }
}

async function deleteAccountFlow() {
  if (!window.confirm('Delete your account and the synced copy of your list?\n\nThis device keeps its blocked list and rules.')) return;
  const state = await accountSend({ action: 'accountDelete' });
  if (!state) return;
  if (!state.needsSignIn) {
    if (!state.signedIn) setStatus('account-status', 'Account deleted.', 'success');
    return;
  }
  accountDeleting = true;
  if (state.provider === 'password') {
    await accountSend({ action: 'accountSendLink', email: state.email });
    accountShow('account-link-form', true);
    setStatus('account-status', 'Paste the link we emailed to finish deleting.', '');
    return;
  }
  const config = accountView.config;
  await accountUse(state.provider === 'apple.com'
    ? await accountAppleCredential(config)
    : await accountGoogleCredential(config));
}

function initAccountCard() {
  if (!document.getElementById('account-card')) return;
  accountOrderButtons();
  bindOnce('account-google-btn', 'click', () => accountRun(async () => {
    await accountUse(await accountGoogleCredential(accountView.config));
  }));
  bindOnce('account-apple-btn', 'click', () => accountRun(async () => {
    await accountUse(await accountAppleCredential(accountView.config));
  }));
  bindOnce('account-email-btn', 'click', () => {
    accountShow('account-email-form', true);
    accountShow('account-link-form', false);
    document.getElementById('account-email-input').focus();
  });
  bindOnce('account-email-form', 'submit', (event) => {
    event.preventDefault();
    accountRun(async () => {
      const email = document.getElementById('account-email-input').value;
      const state = await accountSend({ action: 'accountSendLink', email });
      if (state && !state.error) setStatus('account-status', 'Check your email.', 'success');
    });
  });
  bindOnce('account-link-form', 'submit', (event) => {
    event.preventDefault();
    accountRun(async () => {
      const input = document.getElementById('account-link-input');
      await accountUse({ provider: 'password', link: input.value });
      input.value = '';
    });
  });
  bindOnce('account-again-btn', 'click', () => {
    accountShow('account-link-form', false);
    accountShow('account-email-form', true);
  });
  bindOnce('account-signout-btn', 'click', () => accountRun(async () => {
    accountDeleting = false;
    await accountSend({ action: 'accountSignOut' });
  }));
  bindOnce('account-delete-btn', 'click', () => accountRun(deleteAccountFlow));
  accountSend({ action: 'accountSync' }).catch((e) => console.warn('Intention: could not read the account', e));
}
