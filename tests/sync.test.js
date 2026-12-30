// Accounts and sync. The point of almost every test here is the same: sync is
// never a way round blocking.

import { describe, it, expect } from 'vitest';
import { loadBackground, loadSource, makeMockFetch } from './load.js';

// ---------------------------------------------------------------------------
// A pretend Firebase: enough of Auth and Firestore's REST answers to run two
// devices against one account.
// ---------------------------------------------------------------------------
function makeCloud() {
  const cloud = {
    docs: new Map(),
    deletedUsers: new Set(),
    offline: false,
    conflicts: 0,
    version: 0,
    log: [],
    data(uid = 'u1') {
      const doc = cloud.docs.get(uid);
      return doc ? JSON.parse(doc.fields.data.stringValue) : null;
    },
    put(data, uid = 'u1') {
      cloud.docs.set(uid, {
        fields: { v: { integerValue: '1' }, data: { stringValue: JSON.stringify(data) } },
        updateTime: `t${++cloud.version}`
      });
    }
  };
  const fail = (status, message, code = '') => ({ status, json: { error: { message, status: code } } });
  const session = (uid) => ({
    localId: uid, idToken: `id-${uid}`, refreshToken: `refresh-${uid}`, expiresIn: '3600', email: `${uid}@example.com`
  });
  cloud.fetch = makeMockFetch((url, init) => {
    if (cloud.offline) throw new TypeError('offline');
    const u = new URL(url);
    cloud.log.push(`${init.method} ${u.pathname}`);
    if (u.hostname === 'identitytoolkit.googleapis.com') {
      const body = JSON.parse(init.body);
      if (u.pathname.endsWith('accounts:signInWithIdp')) {
        const uid = new URLSearchParams(body.postBody).get('id_token');
        cloud.deletedUsers.delete(uid);
        return { json: session(uid) };
      }
      if (u.pathname.endsWith('accounts:signInWithEmailLink')) return { json: session(body.email.split('@')[0]) };
      if (u.pathname.endsWith('accounts:sendOobCode')) return { json: {} };
      if (u.pathname.endsWith('accounts:revokeToken')) return { json: {} };
      const uid = body.idToken.slice(3);
      if (cloud.deletedUsers.has(uid)) return fail(400, 'USER_NOT_FOUND');
      if (u.pathname.endsWith('accounts:delete')) cloud.deletedUsers.add(uid);
      return { json: { users: [{}] } };
    }
    if (u.hostname === 'securetoken.googleapis.com') {
      const uid = new URLSearchParams(init.body).get('refresh_token').slice('refresh-'.length);
      if (cloud.deletedUsers.has(uid)) return fail(400, 'USER_NOT_FOUND');
      return { json: { id_token: `id-${uid}`, refresh_token: `refresh-${uid}`, expires_in: '3600' } };
    }
    if (u.hostname === 'firestore.googleapis.com') {
      const uid = u.pathname.split('/users/')[1].split('/')[0];
      if (init.headers.Authorization !== `Bearer id-${uid}`) return fail(403, 'Missing or insufficient permissions.');
      const doc = cloud.docs.get(uid);
      if (init.method === 'GET') return doc ? { json: doc } : fail(404, 'not found', 'NOT_FOUND');
      if (init.method === 'DELETE') { cloud.docs.delete(uid); return { json: {} }; }
      const expected = u.searchParams.get('currentDocument.updateTime');
      if (cloud.conflicts > 0) { cloud.conflicts--; return fail(400, 'stale', 'FAILED_PRECONDITION'); }
      if (expected ? !doc || doc.updateTime !== expected : !!doc) return fail(400, 'stale', 'FAILED_PRECONDITION');
      cloud.docs.set(uid, { fields: JSON.parse(init.body).fields, updateTime: `t${++cloud.version}` });
      return { json: cloud.docs.get(uid) };
    }
    return fail(500, `unexpected ${url}`);
  });
  return cloud;
}

const ENTRY = { maxGrants: 3, passMinutes: 10 };

function device(cloud, seed = {}, opts = {}) {
  const d = loadBackground({ seed: { setupComplete: true, ...seed }, fetch: cloud.fetch, ...opts });
  const store = d.chrome.storage._store;
  const send = (message, sender = {}) => d.ctx.handleMessage(message, sender);
  return {
    ...d,
    store,
    send,
    signIn: (uid = 'u1') => send({ action: 'accountSignIn', credential: { provider: 'google.com', idToken: uid } }),
    sync: () => d.ctx.syncAccountNow(),
    change: (changeType, domain, newValue) => d.ctx.applySettingChange({ changeType, domain, newValue }),
    save: (config) => d.ctx.saveSettings(config),
    pending: () => (store.pendingChanges || []).filter(p => p.changeType === 'sync_loosen'),
    due: () => d.ctx.applyDuePendingChanges(Date.now() + 8 * 24 * 60 * 60000)
  };
}

const blocked = (domains, limits = {}) => ({
  blockedDomains: domains,
  domainLimits: Object.fromEntries(domains.map(d => [d, { ...ENTRY, ...limits[d] }]))
});

// Two devices on one account, holding the same list.
async function pair(seed = blocked(['youtube.com', 'reddit.com'])) {
  const cloud = makeCloud();
  const a = device(cloud, seed);
  await a.signIn();
  const b = device(cloud);
  await b.signIn();
  return { cloud, a, b };
}

describe('signed out', () => {
  it('makes no request, whatever is changed', async () => {
    const cloud = makeCloud();
    const a = device(cloud, blocked(['youtube.com']));
    await a.save({ blockedDomains: ['youtube.com', 'reddit.com'] });
    await a.change('remove', 'youtube.com');
    await a.sync();
    expect(cloud.log).toEqual([]);
  });

  it('cannot be given an account through saveSettings or from a web page', async () => {
    const cloud = makeCloud();
    const a = device(cloud, blocked(['youtube.com']));
    await a.save({ account: { uid: 'u1' }, accountSync: { uid: 'u1' } });
    expect(a.store.account).toBeUndefined();
    const reply = await a.send({ action: 'accountSignIn', credential: { provider: 'google.com', idToken: 'x' } },
      { url: 'https://youtube.com/', tab: { id: 1 }, id: 'ext' });
    expect(reply.error).toBeTruthy();
    expect(cloud.log).toEqual([]);
  });
});

describe('first sync', () => {
  it('gives a new empty device the list, and leaves the account and the first device alone', async () => {
    const { cloud, a, b } = await pair();
    expect(b.store.blockedDomains).toEqual(['reddit.com', 'youtube.com'].sort().reverse());
    expect(b.store.domainLimits['youtube.com']).toMatchObject(ENTRY);
    expect(cloud.data()['site:youtube.com|blocked']).toBe(true);
    const before = structuredClone(a.store.domainLimits);
    await a.sync();
    expect(a.store.blockedDomains).toEqual(['youtube.com', 'reddit.com']);
    expect(a.store.domainLimits).toEqual(before);
    expect(a.pending()).toEqual([]);
  });

  it('never uploads an empty list over the account, even with nothing but defaults', async () => {
    const cloud = makeCloud();
    const a = device(cloud, { ...blocked(['youtube.com']), leaveDelayMinutes: 1440 });
    await a.signIn();
    const held = cloud.data();
    const b = device(cloud);
    await b.signIn();
    expect(cloud.data()).toEqual(held);
  });

  it('does nothing until setup is finished, so a half-written list is not a removal', async () => {
    const cloud = makeCloud();
    const a = device(cloud, blocked(['youtube.com']));
    await a.signIn();
    const b = device(cloud, { setupComplete: false, blockedDomains: ['x.com'] });
    await b.signIn();
    expect(b.store.blockedDomains).toEqual(['x.com']);
    expect(cloud.data()['site:x.com|blocked']).toBeUndefined();
  });

  it('keeps the stricter rule of the two, and both lists', async () => {
    const cloud = makeCloud();
    const a = device(cloud, {
      ...blocked(['youtube.com'], { 'youtube.com': { maxGrants: 2, passMinutes: 30 } }),
      reasonFreeMinutes: 10, gatePauseSeconds: 5
    });
    await a.signIn();
    const b = device(cloud, {
      ...blocked(['youtube.com', 'x.com'], { 'youtube.com': { maxGrants: 6, passMinutes: 5 } }),
      reasonFreeMinutes: 1, gatePauseSeconds: 30
    });
    await b.signIn();
    await a.sync();
    for (const d of [a, b]) {
      expect(d.store.domainLimits['youtube.com']).toMatchObject({ maxGrants: 2, passMinutes: 5 });
      expect(d.store.blockedDomains).toContain('x.com');
      expect(d.store.reasonFreeMinutes).toBe(1);
      expect(d.store.gatePauseSeconds).toBe(30);
      expect(d.pending()).toEqual([]);
    }
  });
});

describe('tightening from another device', () => {
  it('applies at once', async () => {
    const { a, b } = await pair();
    await a.save({
      blockedDomains: [...a.store.blockedDomains, 'x.com'],
      domainLimits: { ...a.store.domainLimits, 'youtube.com': { maxGrants: 1, passMinutes: 5 } },
      leaveDelayMinutes: 4320
    });
    await a.sync();
    await b.sync();
    expect(b.store.blockedDomains).toContain('x.com');
    expect(b.store.domainLimits['youtube.com']).toMatchObject({ maxGrants: 1, passMinutes: 5 });
    expect(b.store.leaveDelayMinutes).toBe(4320);
    expect(b.pending()).toEqual([]);
  });

  it('retires a raise queued here before it', async () => {
    const { a, b } = await pair();
    await b.ctx.requestSettingChange({ changeType: 'increase_limit', domain: 'youtube.com', newValue: { maxGrants: 9 } });
    await a.save({ domainLimits: { ...a.store.domainLimits, 'youtube.com': { maxGrants: 1, passMinutes: 10 } } });
    await a.sync();
    await b.sync();
    await b.due();
    expect(b.store.domainLimits['youtube.com'].maxGrants).toBe(1);
  });
});

describe('loosening from another device', () => {
  it('waits until tomorrow here too, and is not undone in the account meanwhile', async () => {
    const { cloud, a, b } = await pair();
    await a.change('increase_limit', 'youtube.com', { maxGrants: 8 });
    await a.sync();
    await b.sync();
    expect(b.store.domainLimits['youtube.com'].maxGrants).toBe(3);
    expect(b.pending()).toHaveLength(1);
    expect(b.pending()[0].effectiveAt).toBeGreaterThan(Date.now());
    const at = b.pending()[0].requestedAt;
    await b.sync();
    await b.sync();
    expect(b.pending()).toHaveLength(1);
    expect(b.pending()[0].requestedAt).toBe(at);
    expect(cloud.data()['site:youtube.com|intention'].maxGrants).toBe(8);
    await a.sync();
    expect(a.store.domainLimits['youtube.com'].maxGrants).toBe(8);

    await b.due();
    expect(b.store.domainLimits['youtube.com'].maxGrants).toBe(8);
    await b.sync();
    expect(b.pending()).toEqual([]);
  });

  it('includes removing a site', async () => {
    const { a, b } = await pair();
    await a.change('remove', 'youtube.com');
    await a.sync();
    await b.sync();
    expect(b.store.blockedDomains).toContain('youtube.com');
    expect(b.pending()[0].newValue.remove).toBe(true);
    await b.due();
    expect(b.store.blockedDomains).toEqual(['reddit.com']);
    await b.sync();
    await a.sync();
    expect(a.store.blockedDomains).toEqual(['reddit.com']);
  });

  it('stays cancelled once cancelled, without putting the site back elsewhere', async () => {
    const { cloud, a, b } = await pair();
    await a.change('remove', 'youtube.com');
    await a.sync();
    await b.sync();
    await b.ctx.cancelPendingChange(b.pending()[0]);
    await b.sync();
    await a.sync();
    await b.sync();
    expect(b.pending()).toEqual([]);
    expect(b.store.blockedDomains).toContain('youtube.com');
    expect(a.store.blockedDomains).not.toContain('youtube.com');
    expect(cloud.data()['site:youtube.com|blocked']).toBeUndefined();
  });

  it('is dropped if the rule is changed here before it comes due', async () => {
    const { a, b } = await pair();
    await a.change('increase_limit', 'youtube.com', { maxGrants: 8 });
    await a.sync();
    await b.sync();
    await b.save({ domainLimits: { ...b.store.domainLimits, 'youtube.com': { maxGrants: 1, passMinutes: 10 } } });
    await b.due();
    expect(b.store.domainLimits['youtube.com'].maxGrants).toBe(1);
    await b.sync();
    await a.sync();
    expect(a.store.domainLimits['youtube.com'].maxGrants).toBe(1);
  });

  it('is withdrawn if the other device takes it back first', async () => {
    const { a, b } = await pair();
    await a.change('increase_limit', 'youtube.com', { maxGrants: 8 });
    await a.sync();
    await b.sync();
    await a.save({ domainLimits: { ...a.store.domainLimits, 'youtube.com': { maxGrants: 3, passMinutes: 10 } } });
    await a.sync();
    await b.sync();
    expect(b.pending()).toEqual([]);
  });

  it('makes a shorter wait on leaving sit out the longer one', async () => {
    const { a, b } = await pair({ ...blocked(['youtube.com']), leaveDelayMinutes: 4320 });
    await a.change('decrease_leave_delay', null, 60);
    await a.sync();
    await b.sync();
    expect(b.store.leaveDelayMinutes).toBe(4320);
    expect(b.pending()[0].effectiveAt).toBeGreaterThanOrEqual(Date.now() + 4319 * 60000);
  });

  it('cannot be forced by writing the account directly', async () => {
    const { cloud, b } = await pair({
      ...blocked(['youtube.com', 'reddit.com'], { 'youtube.com': { noPasses: true } }),
      leaveDelayMinutes: 1440, reasonFreeMinutes: 0, gatePauseSeconds: 60
    });
    const before = structuredClone(b.store);
    cloud.put({
      'site:youtube.com|blocked': true,
      'site:youtube.com|intention': { maxGrants: 999, passMinutes: 999 },
      'site:youtube.com|noPasses': false,
      'site:youtube.com|schedule': { days: [1], startMinutes: 0, endMinutes: 1 },
      'site:youtube.com|channels': ['UCaaaaaaaaaaaaaaaaaaaaaa'],
      'site:youtube.com|parts': { scope: 'only', parts: ['shorts'] },
      'set:leaveDelayMinutes': 0,
      'set:reasonFreeMinutes': 999,
      'set:gatePauseSeconds': 0
    });
    await b.sync();
    for (const key of ['blockedDomains', 'domainLimits', 'leaveDelayMinutes', 'reasonFreeMinutes', 'gatePauseSeconds']) {
      expect(b.store[key], key).toEqual(before[key]);
    }
    expect(b.pending().length).toBeGreaterThan(5);
  });
});

describe('a rule this device never set', () => {
  it('is not loosened at once by what the account holds', async () => {
    const { cloud, b } = await pair(blocked(['youtube.com']));
    const before = structuredClone(b.store);
    cloud.put({
      'site:youtube.com|blocked': true,
      'site:youtube.com|schedule': { days: [1], startMinutes: 0, endMinutes: 1 },
      'site:youtube.com|longer': { minutes: 90, cadence: 'everyDays', everyDays: 1 },
      'set:reasonFreeMinutes': 999,
      'set:studyPassCapMinutes': 999999
    });
    await b.sync();
    expect(b.store.domainLimits).toEqual(before.domainLimits);
    for (const key of ['reasonFreeMinutes', 'studyPassCapMinutes']) {
      const after = b.ctx.syncCanon(`set:${key}`, b.store[key] ?? null);
      expect(after, key).toEqual(b.ctx.syncCanon(`set:${key}`, before[key] ?? null));
    }
    expect(b.pending().map(p => p.domain)).toEqual(expect.arrayContaining(
      ['site:youtube.com|schedule', 'site:youtube.com|longer', 'set:reasonFreeMinutes']));
  });

  it('stays removed once removed here, instead of coming back from the account', async () => {
    const { cloud, a, b } = await pair(blocked(['youtube.com'], { 'youtube.com': { grayscale: 'always' } }));
    await a.change('loosen_grayscale', 'youtube.com', null);
    await a.sync();
    expect(a.store.domainLimits['youtube.com'].grayscale ?? null).toBe(null);
    expect(cloud.data()['site:youtube.com|grayscale']).toBe(null);
    await b.sync();
    expect(b.store.domainLimits['youtube.com'].grayscale).toBe('always');
  });
});

describe('offline and conflicts', () => {
  it('keeps changes made offline and merges them stricter', async () => {
    const { cloud, a, b } = await pair();
    cloud.offline = true;
    await a.save({ domainLimits: { ...a.store.domainLimits, 'youtube.com': { maxGrants: 2, passMinutes: 10 } } });
    await a.sync();
    expect(a.store.accountSync.error).toMatch(/connection/i);
    cloud.offline = false;
    await b.change('increase_limit', 'youtube.com', { maxGrants: 9 });
    await b.save({ blockedDomains: [...b.store.blockedDomains, 'x.com'] });
    await b.sync();
    await a.sync();
    await b.sync();
    expect(a.store.domainLimits['youtube.com'].maxGrants).toBe(2);
    expect(b.store.domainLimits['youtube.com'].maxGrants).toBe(2);
    expect(a.store.blockedDomains).toContain('x.com');
    expect(a.store.accountSync.error).toBe('');
  });

  it('keeps a site blocked when it is removed here but changed there', async () => {
    const { a, b } = await pair();
    await b.save({ domainLimits: { ...b.store.domainLimits, 'youtube.com': { maxGrants: 1, passMinutes: 10 } } });
    await b.sync();
    await a.change('remove', 'youtube.com');
    await a.sync();
    expect(a.store.blockedDomains).toContain('youtube.com');
    expect(a.store.domainLimits['youtube.com'].maxGrants).toBe(1);
  });

  it('reads again when somebody else wrote first', async () => {
    const { cloud, a } = await pair();
    await a.save({ blockedDomains: [...a.store.blockedDomains, 'x.com'] });
    cloud.conflicts = 1;
    await a.sync();
    expect(cloud.data()['site:x.com|blocked']).toBe(true);
    expect(a.store.accountSync.error).toBe('');
  });

  it('leaves a document from a newer version alone', async () => {
    const { cloud, a } = await pair();
    const doc = cloud.docs.get('u1');
    doc.fields.v.integerValue = '2';
    await a.save({ blockedDomains: [...a.store.blockedDomains, 'x.com'] });
    await a.sync();
    expect(cloud.data()['site:x.com|blocked']).toBeUndefined();
  });
});

describe('what stays on the device', () => {
  it('never sends history, chats, keys or free text about the person', async () => {
    const cloud = makeCloud();
    const a = device(cloud, {
      ...blocked(['youtube.com']), apiKey: 'sk-secret', provider: 'openai', userContext: 'about me',
      chatHistories: { x: [{ role: 'user', content: 'chat words' }] }, dailyStats: { today: { 'youtube.com': {} } },
      serviceReasons: { 'youtube.com': 'why words' }, coachObservations: [{ text: 'noticed' }],
      entitlement: { token: 'money' }, aiMode: true, autoJudgeYouTube: true, coachReadsScreen: true
    });
    await a.signIn();
    const sent = JSON.stringify(cloud.data());
    for (const word of ['sk-secret', 'about me', 'chat words', 'why words', 'noticed', 'money', 'aiMode', 'autoJudge', 'coachReads']) {
      expect(sent).not.toContain(word);
    }
  });

  it('keeps Android apps to Android, and carries them through other devices', async () => {
    const cloud = makeCloud();
    const phone = device(cloud, {
      ...blocked(['youtube.com']), blockedApps: ['com.instagram.android'],
      appLimits: { 'com.instagram.android': { maxGrants: 2, passMinutes: 5, hideTab: true } },
      appLabels: { 'com.instagram.android': 'Instagram' }
    });
    phone.ctx.AndroidInterface = {};
    await phone.signIn();
    const laptop = device(cloud);
    await laptop.signIn();
    await laptop.save({ blockedDomains: [...laptop.store.blockedDomains, 'x.com'] });
    await laptop.sync();
    expect(laptop.store.blockedApps).toBeUndefined();
    expect(cloud.data()['app:android:com.instagram.android|blocked']).toBe(true);
    await phone.sync();
    expect(phone.store.blockedApps).toEqual(['com.instagram.android']);
    expect(phone.store.appLimits['com.instagram.android']).toMatchObject({ maxGrants: 2, hideTab: true });
  });

  it('does not sync from the Safari extension, which takes the list from its app', async () => {
    const cloud = makeCloud();
    const safari = device(cloud, blocked(['youtube.com']), {
      native: true, userAgent: 'Mozilla/5.0 AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19 Safari/605.1.15'
    });
    const reply = await safari.send({ action: 'accountState' });
    expect(reply.supported).toBe(false);
    await safari.sync();
    expect(cloud.log).toEqual([]);
  });
});

describe('signing out and deleting', () => {
  it('signing out changes no rule and drops loosenings queued from elsewhere', async () => {
    const { a, b } = await pair();
    await a.change('remove', 'youtube.com');
    await a.sync();
    await b.sync();
    const before = [b.store.blockedDomains, b.store.domainLimits].map(v => structuredClone(v));
    await b.send({ action: 'accountSignOut' });
    await b.due();
    expect([b.store.blockedDomains, b.store.domainLimits]).toEqual(before);
    expect(b.store.account).toBeNull();
    expect(b.pending()).toEqual([]);
  });

  it('signing back in cannot loosen anything', async () => {
    const { a, b } = await pair();
    await b.send({ action: 'accountSignOut' });
    await a.change('remove', 'youtube.com');
    await a.change('increase_limit', 'reddit.com', { maxGrants: 9 });
    await a.sync();
    await b.signIn();
    expect(b.store.blockedDomains).toContain('youtube.com');
    expect(b.store.domainLimits['reddit.com'].maxGrants).toBe(3);
    expect(b.pending()).toEqual([]);
  });

  it('deleting removes the cloud copy and account, keeps the rules, and is not undone by another device', async () => {
    const { cloud, a, b } = await pair();
    const before = structuredClone(a.store.domainLimits);
    const reply = await a.send({ action: 'accountDelete' });
    expect(reply.signedIn).toBe(false);
    expect(cloud.docs.has('u1')).toBe(false);
    expect(cloud.deletedUsers.has('u1')).toBe(true);
    expect(a.store.domainLimits).toEqual(before);

    await b.save({ blockedDomains: [...b.store.blockedDomains, 'x.com'] });
    await b.sync();
    expect(cloud.docs.has('u1')).toBe(false);
    expect(b.store.account).toBeNull();
    expect(b.store.blockedDomains).toContain('youtube.com');
  });

  it('asks for a fresh sign-in before touching anything', async () => {
    const { cloud, a } = await pair();
    a.store.account.authTime = Date.now() - 3600000;
    const reply = await a.send({ action: 'accountDelete' });
    expect(reply.needsSignIn).toBe(true);
    expect(cloud.docs.has('u1')).toBe(true);
    const wrong = await a.send({ action: 'accountDelete', credential: { provider: 'google.com', idToken: 'u2' } });
    expect(wrong.error).toMatch(/different account/);
    expect(cloud.docs.has('u1')).toBe(true);
  });

  it('revokes the Apple grant with the account', async () => {
    const cloud = makeCloud();
    const a = device(cloud, blocked(['youtube.com']));
    const credential = { provider: 'apple.com', idToken: 'u1', nonce: 'n', authCode: 'code' };
    await a.send({ action: 'accountSignIn', credential });
    const asked = await a.send({ action: 'accountDelete' });
    expect(asked.needsSignIn).toBe(true);
    const reply = await a.send({ action: 'accountDelete', credential });
    expect(reply.appleRevoked).toBe(true);
    expect(cloud.log.join()).toContain('/v2/accounts:revokeToken');
    expect(cloud.docs.has('u1')).toBe(false);
  });

  it('signs in with an emailed link, however it was wrapped', async () => {
    const cloud = makeCloud();
    const a = device(cloud, blocked(['youtube.com']));
    await a.send({ action: 'accountSendLink', email: 'u1@example.com' });
    const inner = 'https://intention-app-mis.firebaseapp.com/__/auth/action?mode=signIn&oobCode=abc';
    const link = `https://mail.example/redirect?q=${encodeURIComponent(inner)}`;
    const reply = await a.send({ action: 'accountSignIn', credential: { provider: 'password', link } });
    expect(reply.signedIn).toBe(true);
    expect(cloud.data()['site:youtube.com|blocked']).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The strictness order itself, checked against the functions the local gate
// uses to decide what counts as a loosening.
// ---------------------------------------------------------------------------
describe('the merged rule is never looser than either side', () => {
  const ctx = loadSource(['parts.js', 'rules.js', 'sync-merge.js']);
  const windows = (s, e, days) => ({ startMinutes: s, endMinutes: e, days });
  const samples = {
    intention: [
      { maxGrants: 0, passMinutes: 5 }, { maxGrants: 3, passMinutes: 10 }, { maxGrants: 10, passMinutes: 2 },
      { intentionMode: 'dailyTime', dailyTimeMinutes: 0 }, { intentionMode: 'dailyTime', dailyTimeMinutes: 30 },
      { intentionMode: 'dailyTime', dailyTimeMinutes: 90 }
    ],
    schedule: [null, windows(540, 1020, [1, 2, 3]), windows(0, 720, [1, 2]), windows(1320, 360, [5, 6]),
      { windows: [windows(0, 60, [0]), windows(600, 700, [4])] }],
    longer: [null, { minutes: 60, cadence: 'everyDays', everyDays: 7 },
      { minutes: 30, cadence: 'everyDays', everyDays: 3, midpointCheckin: false },
      { minutes: 90, cadence: 'daysOfWeek', days: [0, 6] }, { minutes: 45, cadence: 'daysOfWeek', days: [6] }],
    grayscale: [null, 'hours', 'always']
  };
  const loosens = {
    intention: (a, b) => ctx.isBaseIntentionLoosening(a, b),
    schedule: (a, b) => ctx.isScheduleLoosening(a, b),
    longer: (a, b) => ctx.isLongerAllowanceLoosening(a, b),
    grayscale: (a, b) => ctx.isGrayscaleLoosening(a, b)
  };

  for (const [rule, values] of Object.entries(samples)) {
    it(rule, () => {
      const key = `site:youtube.com|${rule}`;
      for (const x of values) {
        for (const y of values) {
          const a = ctx.syncCanon(key, x);
          const b = ctx.syncCanon(key, y);
          const met = ctx.syncMeet(key, a, b);
          expect(loosens[rule](a, met), JSON.stringify([a, b, met])).toBe(false);
          expect(loosens[rule](b, met), JSON.stringify([a, b, met])).toBe(false);
          if (!loosens[rule](a, b)) expect(loosens[rule](b, met)).toBe(false);
        }
      }
    });
  }

  it('lists of exceptions intersect, hidden things add up, part rules fall back to the whole site', () => {
    const meet = (rule, a, b) => ctx.syncMeet(`site:youtube.com|${rule}`, a, b);
    expect(meet('accounts', ['a', 'b'], ['b', 'c'])).toEqual(['b']);
    expect(meet('hideUi', ['a'], ['b'])).toEqual(['a', 'b']);
    expect(meet('noPasses', true, false)).toBe(true);
    expect(meet('parts', { scope: 'only', parts: ['a'] }, { scope: 'except', parts: ['b'] })).toBeNull();
    expect(meet('parts', { scope: 'only', parts: ['shorts'] }, null)).toBeNull();
    expect(meet('playlists', [{ id: 'p', videoIds: ['1', '2'] }], [{ id: 'p', videoIds: ['2', '3'] }]))
      .toEqual([{ id: 'p', videoIds: ['2'] }]);
  });
});
