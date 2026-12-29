// Backend hardening: the Apple chain-of-trust checks beyond the pinned root,
// malformed-input handling, outbound timeouts, the OpenAI output cap, the
// global sandbox budget, reports kept out of the ledger, atomic durable
// writes, and token revocation (on refund and by the operator).
//
// Same environment as server.test.js: development mode with the receipt
// bypass on, so endpoint tests inject verification. Where a test needs the
// real production path it flips the relevant config field and restores it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.INTENTION_TOKEN_SECRET = 'test-secret-do-not-use';
process.env.INTENTION_LLM_API_KEY = 'test-llm-key';
process.env.INTENTION_LLM_PROVIDER = 'anthropic';
process.env.INTENTION_LLM_MODEL = 'claude-sonnet-5';
process.env.NODE_ENV = 'development';
process.env.INTENTION_ALLOW_UNVERIFIED_RECEIPTS = '1';
process.env.INTENTION_WEBHOOK_SECRET = 'test-webhook-secret';

const { handleRequest } = await import('../server/src/app.js');
const { signToken, subjectFor } = await import('../server/src/tokens.js');
const {
  MemoryStore, FileStore, StoreError, adjustBalance, getBalanceMicros, getCreditRecord,
  getTokenVersion, refundTopUp, markCredited
} = await import('../server/src/store.js');
const {
  verifyAppleJWS, verifyAppleReceipt, decodeJWS, VerificationError,
  APPLE_RECEIPT_SIGNING_OID, APPLE_WWDR_INTERMEDIATE_OID
} = await import('../server/src/apple.js');
const { verifyGooglePurchase, resetGoogleAccessTokenCache } = await import('../server/src/google.js');
const { callCoachLLM, UpstreamError, resetOpenAiWifCache } = await import('../server/src/llm.js');
const { ChatUsage, isPromoRecord, configAlerts } = await import('../server/src/stats.js');
const { Reservations } = await import('../server/src/reservations.js');
const { RateLimiter } = await import('../server/src/ratelimit.js');
const { MemoryReportStore, FileReportStore } = await import('../server/src/reports.js');
const { config, creditMicrosForTopUp, assertBootConfig } = await import('../server/src/config.js');

const SECRET = 'test-secret-do-not-use';
const CREDIT1 = creditMicrosForTopUp('apple', 1);
const PRODUCT1 = 'uk.co.maybeitssoftware.intention.coach.credit1';

const appleResult = { productId: PRODUCT1, creditId: 'txn-1', appAccountToken: 'acct-apple-1' };

const deps = (overrides = {}) => ({
  store: new MemoryStore(),
  reservations: new Reservations(),
  rateLimiter: new RateLimiter(),
  reports: new MemoryReportStore(),
  verifyApple: async () => appleResult,
  verifyGoogle: async () => ({
    productId: 'intention_coach_credit_1', creditId: 'order-1',
    purchaseToken: 'ptoken-1', obfuscatedExternalAccountId: 'acct-google-1'
  }),
  consumeGoogle: async () => {},
  callCoachLLM: async () => ({ text: 'ok', toolCalls: [], usage: { inputTokens: 10, outputTokens: 10 } }),
  ...overrides
});

const post = (path, body, headers = {}, d = deps()) =>
  handleRequest({ method: 'POST', path, headers, body }, d);

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const fakeJWS = (payload, header = { alg: 'ES256' }) => `${b64url(header)}.${b64url(payload)}.sig`;

// Temporarily overrides fields on a config sub-object, restored after each test.
const restorers = [];
function override(target, fields) {
  const saved = Object.fromEntries(Object.keys(fields).map(k => [k, target[k]]));
  Object.assign(target, fields);
  restorers.push(() => Object.assign(target, saved));
}
afterEach(() => {
  while (restorers.length) restorers.pop()();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---- A locally minted StoreKit-shaped chain ---------------------------------
//
// root (CA) -> intermediate (CA, WWDR marker) -> leaf (not CA, receipt-signing
// marker), all ES256. The real Apple root can't be used, so tests pin this
// root via verifyAppleJWS's rootFingerprints option — which is exactly what
// lets every check AFTER the pin be exercised, one broken property at a time.

function der(tag, content) {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content);
  if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const lengthBytes = [];
  for (let remaining = body.length; remaining > 0; remaining >>= 8) lengthBytes.unshift(remaining & 0xff);
  return Buffer.concat([Buffer.from([tag, 0x80 | lengthBytes.length, ...lengthBytes]), body]);
}

const ECDSA_SHA256 = der(0x30, der(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])));
const BASIC_CONSTRAINTS_OID = der(0x06, Buffer.from([0x55, 0x1d, 0x13]));

function name(cn) {
  return der(0x30, der(0x31, der(0x30, Buffer.concat([
    der(0x06, Buffer.from([0x55, 0x04, 0x03])),
    der(0x0c, Buffer.from(cn))
  ]))));
}

function validity() {
  const fmt = (date) => date.toISOString().replace(/[-:]/g, '').slice(2, 14) + 'Z';
  return der(0x30, Buffer.concat([
    der(0x17, Buffer.from(fmt(new Date(Date.now() - 86400000)))),
    der(0x17, Buffer.from(fmt(new Date(Date.now() + 86400000))))
  ]));
}

function extension(oidTlv, value, critical = false) {
  return der(0x30, Buffer.concat([
    oidTlv,
    ...(critical ? [der(0x01, Buffer.from([0xff]))] : []),
    der(0x04, value)
  ]));
}

const basicConstraints = (ca) =>
  extension(BASIC_CONSTRAINTS_OID, der(0x30, ca ? der(0x01, Buffer.from([0xff])) : Buffer.alloc(0)), true);
// Apple's marker extensions carry an ASN.1 NULL; only their presence matters.
const marker = (oidTlv) => extension(oidTlv, der(0x05, Buffer.alloc(0)));

let serial = 1;
function certificate({ subject, issuer, publicKey, signingKey, extensions = [] }) {
  const tbs = der(0x30, Buffer.concat([
    der(0xa0, der(0x02, Buffer.from([0x02]))),
    der(0x02, Buffer.from([serial++ & 0x7f || 1])),
    ECDSA_SHA256,
    name(issuer), validity(), name(subject),
    publicKey.export({ type: 'spki', format: 'der' }),
    ...(extensions.length ? [der(0xa3, der(0x30, Buffer.concat(extensions)))] : [])
  ]));
  const signature = crypto.sign('sha256', tbs, signingKey);
  return der(0x30, Buffer.concat([tbs, ECDSA_SHA256, der(0x03, Buffer.concat([Buffer.from([0]), signature]))]));
}

const ec = () => crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

// Every property the verifier checks is a switch, so a test can break exactly
// one of them and see that one check, and only it, fire.
function makeChain({
  rootCa = true, intermediateCa = true, leafCa = false,
  wwdrMarker = true, receiptMarker = true
} = {}) {
  const root = ec(), intermediate = ec(), leaf = ec();
  const rootDer = certificate({
    subject: 'Test Root', issuer: 'Test Root', publicKey: root.publicKey, signingKey: root.privateKey,
    extensions: [basicConstraints(rootCa)]
  });
  const intermediateDer = certificate({
    subject: 'Test WWDR', issuer: 'Test Root', publicKey: intermediate.publicKey, signingKey: root.privateKey,
    extensions: [basicConstraints(intermediateCa), ...(wwdrMarker ? [marker(APPLE_WWDR_INTERMEDIATE_OID)] : [])]
  });
  const leafDer = certificate({
    subject: 'Test Receipt Signer', issuer: 'Test WWDR', publicKey: leaf.publicKey, signingKey: intermediate.privateKey,
    extensions: [basicConstraints(leafCa), ...(receiptMarker ? [marker(APPLE_RECEIPT_SIGNING_OID)] : [])]
  });
  const pin = new Set([new crypto.X509Certificate(rootDer).fingerprint256.toUpperCase()]);
  return {
    x5c: [leafDer, intermediateDer, rootDer].map(c => c.toString('base64')),
    leafKey: leaf.privateKey,
    pin
  };
}

function signJWS(payload, chain, header = {}) {
  const h = b64url({ alg: 'ES256', x5c: chain.x5c, ...header });
  const body = b64url(payload);
  const sig = crypto.sign('sha256', Buffer.from(`${h}.${body}`), {
    key: chain.leafKey, dsaEncoding: 'ieee-p1363'
  }).toString('base64url');
  return `${h}.${body}.${sig}`;
}

describe('Apple JWS chain of trust, beyond the pinned root', () => {
  const payload = { transactionId: 't-1', productId: PRODUCT1 };

  it('accepts a well-formed StoreKit-shaped chain', () => {
    const chain = makeChain();
    expect(verifyAppleJWS(signJWS(payload, chain), { rootFingerprints: chain.pin })).toEqual(payload);
  });

  // Apple issues a great many certificates under its roots; only the
  // receipt-signing one may sign a transaction.
  it('rejects a leaf without the receipt-signing marker', () => {
    const chain = makeChain({ receiptMarker: false });
    expect(() => verifyAppleJWS(signJWS(payload, chain), { rootFingerprints: chain.pin }))
      .toThrow(/receipt-signing certificate/);
  });

  it('rejects an intermediate without the WWDR marker', () => {
    const chain = makeChain({ wwdrMarker: false });
    expect(() => verifyAppleJWS(signJWS(payload, chain), { rootFingerprints: chain.pin }))
      .toThrow(/WWDR/);
  });

  it('rejects an intermediate that is not a CA', () => {
    const chain = makeChain({ intermediateCa: false });
    expect(() => verifyAppleJWS(signJWS(payload, chain), { rootFingerprints: chain.pin }))
      .toThrow(VerificationError);
  });

  it('rejects a root that is not a CA', () => {
    const chain = makeChain({ rootCa: false });
    expect(() => verifyAppleJWS(signJWS(payload, chain), { rootFingerprints: chain.pin }))
      .toThrow(VerificationError);
  });

  it('rejects a leaf that is itself a CA', () => {
    const chain = makeChain({ leafCa: true });
    expect(() => verifyAppleJWS(signJWS(payload, chain), { rootFingerprints: chain.pin }))
      .toThrow(/receipt-signing certificate/);
  });

  it('rejects any algorithm but ES256, whatever the signature', () => {
    const chain = makeChain();
    for (const alg of ['HS256', 'none', 'RS256', undefined]) {
      expect(() => verifyAppleJWS(signJWS(payload, chain, { alg }), { rootFingerprints: chain.pin }))
        .toThrow(/ES256/);
    }
  });

  it('rejects a chain that is not exactly leaf, intermediate, root', () => {
    const chain = makeChain();
    const short = { ...chain, x5c: chain.x5c.slice(0, 2) };
    expect(() => verifyAppleJWS(signJWS(payload, short), { rootFingerprints: chain.pin }))
      .toThrow(/malformed/);
  });

  it('rejects a payload signed by a key other than the leaf', () => {
    const chain = makeChain();
    const forged = { ...chain, leafKey: ec().privateKey };
    expect(() => verifyAppleJWS(signJWS(payload, forged), { rootFingerprints: chain.pin }))
      .toThrow(/signature does not match/);
  });
});

describe('malformed Apple JWS is a VerificationError, never a 500', () => {
  const header = b64url({ alg: 'ES256' });
  const body = b64url({ transactionId: 't' });
  const cases = {
    'non-base64 JSON header': `!!!.${body}.sig`,
    'header that is not JSON': `${Buffer.from('not json').toString('base64url')}.${body}.sig`,
    'header that is JSON but not an object': `${b64url('just a string')}.${body}.sig`,
    'payload that is null': `${header}.${b64url(null)}.sig`
  };
  for (const [label, jws] of Object.entries(cases)) {
    it(`decodeJWS: ${label}`, () => {
      expect(() => decodeJWS(jws)).toThrow(VerificationError);
    });
  }

  it('rejects a non-string x5c entry', () => {
    const jws = `${b64url({ alg: 'ES256', x5c: [{}, 1, null] })}.${body}.sig`;
    expect(() => verifyAppleJWS(jws)).toThrow(VerificationError);
  });

  it('rejects x5c entries that are not certificates', () => {
    const jws = `${b64url({ alg: 'ES256', x5c: ['bm90IGEgY2VydA==', 'AAAA', 'zzzz'] })}.${body}.sig`;
    expect(() => verifyAppleJWS(jws)).toThrow(VerificationError);
  });

  it('rejects a signature of the wrong length without a raw crypto error', () => {
    const chain = makeChain();
    const [h, p] = signJWS({ transactionId: 't' }, chain).split('.');
    expect(() => verifyAppleJWS(`${h}.${p}.AAAA`, { rootFingerprints: chain.pin }))
      .toThrow(/signature does not match/);
  });

  it('/v1/entitlement/verify answers a junk receipt with a 401', async () => {
    const res = await post('/v1/entitlement/verify', { platform: 'apple', receipt: `!!!.${body}.sig` }, {},
      deps({ verifyApple: verifyAppleReceipt }));
    expect(res.status).toBe(401);
  });

  it('the Apple webhook answers a junk signedPayload with a 401', async () => {
    const res = await post('/v1/webhooks/apple', { signedPayload: `${b64url([1, 2])}.${body}.sig` });
    expect(res.status).toBe(401);
  });

  it('the Apple webhook answers a junk nested signedTransactionInfo with a 401', async () => {
    const signedPayload = fakeJWS({ notificationType: 'REFUND', data: { signedTransactionInfo: { not: 'a string' } } });
    const res = await post('/v1/webhooks/apple', { signedPayload });
    expect(res.status).toBe(401);
  });
});

describe('Apple verification fails closed without App Store Server API credentials', () => {
  it('refuses a receipt as upstream_unavailable rather than trusting its signature', async () => {
    override(config, { allowUnverifiedReceipts: false });
    override(config.apple, { issuerId: '', keyId: '', privateKey: '' });
    await expect(verifyAppleReceipt(fakeJWS({ transactionId: 't', productId: PRODUCT1 })))
      .rejects.toMatchObject({ code: 'upstream_unavailable' });
  });

  it('and the endpoint answers that with a 503, so the client keeps the receipt', async () => {
    override(config, { allowUnverifiedReceipts: false });
    override(config.apple, { issuerId: '', keyId: '', privateKey: '' });
    const res = await post('/v1/entitlement/verify', { platform: 'apple', receipt: fakeJWS({}) }, {},
      deps({ verifyApple: verifyAppleReceipt }));
    expect(res.status).toBe(503);
  });
});

describe('assertBootConfig and Apple credentials', () => {
  const silent = { warn() {}, error() {} };
  const appleKey = ec().privateKey.export({ type: 'pkcs8', format: 'pem' });

  it('refuses a production boot with any Apple credential missing', () => {
    override(config, { env: 'production' });
    for (const missing of ['issuerId', 'keyId', 'privateKey']) {
      override(config.apple, { issuerId: 'iss', keyId: 'kid', privateKey: appleKey, [missing]: '' });
      expect(assertBootConfig(silent)).toBe(false);
    }
  });

  it('refuses a production boot with an unreadable Apple key', () => {
    override(config, { env: 'production' });
    override(config.apple, { issuerId: 'iss', keyId: 'kid', privateKey: 'not a pem' });
    expect(assertBootConfig(silent)).toBe(false);
  });

  it('boots production with all three present', () => {
    override(config, { env: 'production' });
    override(config.apple, { issuerId: 'iss', keyId: 'kid', privateKey: appleKey });
    expect(assertBootConfig(silent)).toBe(true);
  });

  it('only warns in development', () => {
    override(config.apple, { issuerId: '', keyId: '', privateKey: '' });
    const warn = vi.fn();
    expect(assertBootConfig({ warn, error() {} })).toBe(true);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/Apple receipts will be refused/);
  });
});

// ---- Outbound timeouts ------------------------------------------------------

// A fetch that never answers until its AbortSignal fires.
function hangingFetch() {
  return vi.fn((url, { signal } = {}) => new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
}

describe('store API calls are bounded by a timeout', () => {
  it('a hung App Store Server API surfaces as upstream_unavailable', async () => {
    vi.useFakeTimers();
    const fetch = hangingFetch();
    vi.stubGlobal('fetch', fetch);
    override(config.apple, {
      issuerId: 'iss', keyId: 'kid', privateKey: ec().privateKey.export({ type: 'pkcs8', format: 'pem' })
    });
    const pending = verifyAppleReceipt(fakeJWS({ transactionId: 't', productId: PRODUCT1 }));
    const assertion = expect(pending).rejects.toMatchObject({ code: 'upstream_unavailable', message: /timed out/ });
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('a hung Google token exchange surfaces as upstream_unavailable', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    override(config, { allowUnverifiedReceipts: false });
    override(config.google, {
      clientEmail: 'svc@example.iam.gserviceaccount.com',
      privateKey: crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
    });
    const pending = verifyGooglePurchase({ purchaseToken: 'pt', productId: 'intention_coach_credit_1' });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'upstream_unavailable', message: /timed out/ });
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });
});

// ---- LLM output cap ---------------------------------------------------------

describe('the hosted coach caps output on every provider', () => {
  const okFetch = (reply) => vi.fn(async () => ({ ok: true, json: async () => reply }));

  it('sends max_completion_tokens to OpenAI', async () => {
    const fetch = okFetch({ choices: [{ message: { content: 'hi' } }], usage: {} });
    vi.stubGlobal('fetch', fetch);
    await callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] },
      { provider: 'openai', model: 'gpt-5.6-terra' });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.max_completion_tokens).toBe(config.llm.maxTokens);
  });

  it('turns GPT-5 reasoning off even with no tools, so it cannot spend the cap thinking', async () => {
    const fetch = okFetch({ choices: [{ message: { content: 'hi' } }], usage: {} });
    vi.stubGlobal('fetch', fetch);
    await callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], tools: [] },
      { provider: 'openai', model: 'gpt-5.6-terra' });
    expect(JSON.parse(fetch.mock.calls[0][1].body).reasoning_effort).toBe('none');
  });

  it('and still sends max_tokens to Anthropic', async () => {
    const fetch = okFetch({ content: [{ type: 'text', text: 'hi' }], usage: {} });
    vi.stubGlobal('fetch', fetch);
    await callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] }, { provider: 'anthropic' });
    expect(JSON.parse(fetch.mock.calls[0][1].body).max_tokens).toBe(config.llm.maxTokens);
  });
});

// ---- Global sandbox budget --------------------------------------------------

describe('sandbox credit has a daily budget across every subject', () => {
  // Each purchase under a brand-new account UUID — a fresh subject, and so a
  // fresh per-subject cap. That is the attack the daily budget exists for.
  const sandboxAs = (n) => ({
    ...appleResult, environment: 'sandbox', creditId: `sbx-${n}`, appAccountToken: `fresh-uuid-${n}`
  });
  const buy = (store, n) => post('/v1/entitlement/verify', { platform: 'apple', receipt: 'jws' }, {},
    deps({ store, verifyApple: async () => sandboxAs(n) }));

  it('stops crediting fresh subjects once the day\'s budget is spent', async () => {
    const store = new MemoryStore();
    const days = config.apple.sandboxDailyBudgetGbp / config.apple.sandboxCreditCapGbp;
    for (let i = 0; i < days; i++) {
      expect((await buy(store, i)).body.balanceMicros).toBe(CREDIT1);
    }
    const over = await buy(store, 'over');
    expect(over.status).toBe(200); // still a success, exactly as past the per-subject cap
    expect(over.body.balanceMicros).toBe(0);
  });

  it('clamps the purchase that crosses the budget to what is left of it', async () => {
    override(config.apple, { sandboxDailyBudgetGbp: 1.5 });
    const store = new MemoryStore();
    await buy(store, 1);
    const res = await buy(store, 2);
    expect(res.body.balanceMicros).toBe(creditMicrosForTopUp('apple', 1.5) - CREDIT1);
  });

  it('resets on the next UTC day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T12:00:00Z'));
    override(config.apple, { sandboxDailyBudgetGbp: 1 });
    const store = new MemoryStore();
    await buy(store, 1);
    expect((await buy(store, 2)).body.balanceMicros).toBe(0);
    vi.setSystemTime(new Date('2026-03-02T00:00:01Z'));
    expect((await buy(store, 3)).body.balanceMicros).toBe(CREDIT1);
  });

  it('never limits a production purchase', async () => {
    override(config.apple, { sandboxDailyBudgetGbp: 1 });
    const store = new MemoryStore();
    await buy(store, 1);
    const res = await post('/v1/entitlement/verify', { platform: 'apple', receipt: 'jws' }, {},
      deps({ store, verifyApple: async () => ({ ...appleResult, creditId: 'real-1', environment: 'production' }) }));
    expect(res.body.balanceMicros).toBe(CREDIT1);
  });

  it('0 refuses sandbox credit outright', async () => {
    override(config.apple, { sandboxDailyBudgetGbp: 0 });
    expect((await buy(new MemoryStore(), 1)).body.balanceMicros).toBe(0);
  });
});

// ---- Reports out of the ledger ----------------------------------------------

describe('coach reports have their own bounded store', () => {
  const tmp = () => join(mkdtempSync(join(tmpdir(), 'intention-reports-')), 'reports.jsonl');

  it('the memory store keeps only the most recent N', () => {
    const reports = new MemoryReportStore({ maxRecords: 3 });
    for (let i = 0; i < 5; i++) reports.add({ i });
    expect(reports.records.map(r => r.i)).toEqual([2, 3, 4]);
  });

  it('the file store appends one JSON line per report', () => {
    const file = tmp();
    const reports = new FileReportStore(file);
    reports.add({ reported: 'a' });
    reports.add({ reported: 'b' });
    expect(readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse)).toEqual([{ reported: 'a' }, { reported: 'b' }]);
  });

  it('rotates rather than growing past its byte cap, keeping the newest', () => {
    const file = tmp();
    const reports = new FileReportStore(file, { maxBytes: 200 });
    for (let i = 0; i < 20; i++) reports.add({ i, pad: 'x'.repeat(40) });
    expect(statSync(file).size).toBeLessThanOrEqual(200);
    expect(statSync(`${file}.1`).size).toBeLessThanOrEqual(200);
    const newest = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse).at(-1);
    expect(newest.i).toBe(19);
  });

  it('picks up its size across a restart', () => {
    const file = tmp();
    new FileReportStore(file, { maxBytes: 200 }).add({ pad: 'x'.repeat(150) });
    const again = new FileReportStore(file, { maxBytes: 200 });
    again.add({ pad: 'y'.repeat(150) });
    expect(existsSync(`${file}.1`)).toBe(true);
  });

  it('a report never writes the durable ledger', async () => {
    const stateFile = join(mkdtempSync(join(tmpdir(), 'intention-state-')), 'state.json');
    const store = new FileStore(stateFile);
    const persist = vi.spyOn(store, 'persist');
    const res = await post('/v1/report', { reported: 'something' }, {}, deps({ store }));
    expect(res.status).toBe(200);
    expect(persist).not.toHaveBeenCalled();
  });
});

// ---- Durable writes are atomic ----------------------------------------------

describe('a failed state-file write leaves memory exactly as it was', () => {
  const stateFile = () => join(mkdtempSync(join(tmpdir(), 'intention-state-')), 'state.json');
  const diskFull = (store) => vi.spyOn(store, 'persist').mockImplementation(() => {
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });

  it('a single set rolls back and throws StoreError', () => {
    const store = new FileStore(stateFile());
    store.set('k', 'before', null);
    diskFull(store);
    expect(() => store.set('k', 'after', null)).toThrow(StoreError);
    expect(() => store.set('fresh', 1, null)).toThrow(StoreError);
    expect(store.get('k')).toBe('before');
    expect(store.get('fresh')).toBe(null);
  });

  it('a batch rolls back every key it touched', () => {
    const store = new FileStore(stateFile());
    store.set('a', 1, null);
    diskFull(store);
    expect(() => store.batch(() => {
      store.set('a', 2, null);
      store.set('b', 2, null);
      store.delete('a');
    })).toThrow(StoreError);
    expect(store.get('a')).toBe(1);
    expect(store.get('b')).toBe(null);
  });

  it('a batch persists once, not once per write', () => {
    const store = new FileStore(stateFile());
    const persist = vi.spyOn(store, 'persist');
    store.batch(() => { store.set('a', 1, null); store.set('b', 2, null); store.increment('c'); });
    expect(persist).toHaveBeenCalledTimes(1);
  });

  // The divergence this exists to close: the credit marker used to land in
  // memory and then the flush fail, so the purchase read as credited with no
  // balance behind it, and every retry added nothing.
  it('a credit whose write fails is a 503 with nothing recorded, and the retry credits once', async () => {
    const file = stateFile();
    const store = new FileStore(file);
    const persist = diskFull(store);
    const failed = await post('/v1/entitlement/verify', { platform: 'apple', receipt: 'jws' }, {}, deps({ store }));
    expect(failed.status).toBe(503);
    expect(failed.body.code).toBe('store_unavailable');
    expect(getCreditRecord('apple', 'txn-1', store)).toBe(null);
    expect(getBalanceMicros(subjectFor('apple', 'acct-apple-1'), store)).toBe(0);

    persist.mockRestore();
    const retried = await post('/v1/entitlement/verify', { platform: 'apple', receipt: 'jws' }, {}, deps({ store }));
    expect(retried.status).toBe(200);
    expect(retried.body.balanceMicros).toBe(CREDIT1);
    expect(getBalanceMicros(subjectFor('apple', 'acct-apple-1'), new FileStore(file))).toBe(CREDIT1);
  });

  it('a refund whose write fails leaves the credit and the token version untouched', () => {
    const store = new FileStore(stateFile());
    adjustBalance('sub-r', CREDIT1, store);
    markCredited('apple', 'txn-r', { subject: 'sub-r', productId: PRODUCT1, creditMicros: CREDIT1, refunded: false }, store);
    diskFull(store);
    expect(() => refundTopUp('apple', 'txn-r', {}, store)).toThrow(StoreError);
    expect(getBalanceMicros('sub-r', store)).toBe(CREDIT1);
    expect(getCreditRecord('apple', 'txn-r', store).refunded).toBe(false);
    expect(getTokenVersion('sub-r', store)).toBe(0);
  });
});

// ---- Token revocation -------------------------------------------------------

describe('a refund revokes the subject\'s tokens', () => {
  const chat = (token, d) => post('/v1/chat', { messages: [{ role: 'user', content: 'hi' }] },
    { authorization: `Bearer ${token}` }, d);

  it('on an Apple refund notification', async () => {
    const d = deps();
    const verified = await post('/v1/entitlement/verify', { platform: 'apple', receipt: 'jws' }, {}, d);
    const sub = subjectFor('apple', 'acct-apple-1');
    adjustBalance(sub, CREDIT1, d.store); // so a surviving token would otherwise still chat

    const signedPayload = fakeJWS({
      notificationType: 'REFUND',
      data: { signedTransactionInfo: fakeJWS({ transactionId: 'txn-1', appAccountToken: 'acct-apple-1', productId: PRODUCT1 }) }
    });
    expect((await post('/v1/webhooks/apple', { signedPayload }, {}, d)).status).toBe(200);
    expect(getTokenVersion(sub, d.store)).toBe(1);
    expect((await chat(verified.body.token, d)).status).toBe(401);
    expect((await post('/v1/entitlement/refresh', { token: verified.body.token }, {}, d)).status).toBe(401);
  });

  it('on a Google voided-purchase notification', async () => {
    const d = deps();
    await post('/v1/entitlement/verify', { platform: 'google', receipt: { purchaseToken: 'ptoken-1' } }, {}, d);
    const data = Buffer.from(JSON.stringify({ voidedPurchaseNotification: { purchaseToken: 'ptoken-1', orderId: 'order-1' } })).toString('base64');
    const res = await post('/v1/webhooks/google', { message: { data } },
      { authorization: 'Bearer test-webhook-secret' }, d);
    expect(res.status).toBe(200);
    expect(getTokenVersion(subjectFor('google', 'acct-google-1'), d.store)).toBe(1);
  });

  it('but a refund that claws back nothing revokes nothing', () => {
    const store = new MemoryStore();
    refundTopUp('apple', 'never-credited', { subject: 'sub-x' }, store);
    expect(getTokenVersion('sub-x', store)).toBe(0);
  });

  it('and recovery never revokes', async () => {
    const d = deps({ verifyApple: async () => ({ ...appleResult, appAccountToken: 'aaaaaaaa-1111' }) });
    const verified = await post('/v1/entitlement/verify', { platform: 'apple', receipt: 'jws' }, {}, d);
    const recovered = await post('/v1/entitlement/recover', { platform: 'apple', accountToken: 'aaaaaaaa-1111' }, {}, d);
    expect(recovered.status).toBe(200);
    expect(getTokenVersion(subjectFor('apple', 'aaaaaaaa-1111'), d.store)).toBe(0);
    expect((await chat(verified.body.token, d)).status).toBe(200);
  });
});

describe('POST /v1/admin/move-balance', () => {
  const ADMIN = 'a'.repeat(48);
  const admin = { authorization: `Bearer ${ADMIN}` };
  const from = subjectFor('google', 'old-device');
  const to = subjectFor('google', 'new-device');

  beforeEach(() => override(config, { adminSecret: ADMIN }));

  it('is operator-only', async () => {
    expect((await post('/v1/admin/move-balance', { from, to })).status).toBe(401);
    override(config, { adminSecret: '' });
    expect((await post('/v1/admin/move-balance', { from, to }, admin)).status).toBe(404);
  });

  it('moves the whole balance and re-points only the named purchases', async () => {
    const d = deps();
    await post('/v1/entitlement/verify', { platform: 'google', receipt: { purchaseToken: 'ptoken-1' } }, {}, d);
    const owner = subjectFor('google', 'acct-google-1');
    const res = await post('/v1/admin/move-balance', {
      fromPlatform: 'google', fromAccountToken: 'acct-google-1', toPlatform: 'google', toAccountToken: 'new-device',
      platform: 'google', purchaseTokens: ['ptoken-1', 'not-a-purchase']
    }, admin, d);
    expect(res.status).toBe(200);
    expect(res.body.repointed).toBe(1);
    expect(getBalanceMicros(owner, d.store)).toBe(0);
    expect(getBalanceMicros(to, d.store)).toBe(res.body.balanceMicros);
    expect(res.body.balanceMicros).toBeGreaterThan(0);
  });

  it('refuses a missing or identical pair', async () => {
    expect((await post('/v1/admin/move-balance', { from }, admin)).status).toBe(400);
    expect((await post('/v1/admin/move-balance', { from, to: from }, admin)).status).toBe(400);
  });

  it('recovery on its own never moves anyone else\'s balance', async () => {
    const d = deps();
    adjustBalance(from, CREDIT1, d.store);
    const res = await post('/v1/entitlement/recover', { platform: 'google', accountToken: 'new-device' }, {}, d);
    expect(res.status).toBe(404);
    expect(getBalanceMicros(from, d.store)).toBe(CREDIT1);
  });
});

describe('POST /v1/admin/revoke', () => {
  const ADMIN = 'a'.repeat(48);
  const admin = { authorization: `Bearer ${ADMIN}` };
  const sub = subjectFor('apple', 'acct-admin-1');
  const tokenFor = (d) => signToken({ sub, platform: 'apple', productId: PRODUCT1, tv: getTokenVersion(sub, d.store) }, SECRET, 60_000);

  beforeEach(() => override(config, { adminSecret: ADMIN }));

  it('does not exist unless a long admin secret is configured', async () => {
    override(config, { adminSecret: '' });
    expect((await post('/v1/admin/revoke', { subject: sub }, admin)).status).toBe(404);
    override(config, { adminSecret: 'short' });
    expect((await post('/v1/admin/revoke', { subject: sub }, { authorization: 'Bearer short' })).status).toBe(404);
  });

  it('refuses a wrong or missing secret', async () => {
    expect((await post('/v1/admin/revoke', { subject: sub }, { authorization: `Bearer ${'b'.repeat(48)}` })).status).toBe(401);
    expect((await post('/v1/admin/revoke', { subject: sub })).status).toBe(401);
  });

  it('revokes every outstanding token for the subject, leaving the balance alone', async () => {
    const d = deps();
    adjustBalance(sub, CREDIT1, d.store);
    const token = tokenFor(d);
    const res = await post('/v1/admin/revoke', { subject: sub }, admin, d);
    expect(res.status).toBe(200);
    expect(res.body.tokenVersion).toBe(1);
    const chat = await post('/v1/chat', { messages: [{ role: 'user', content: 'hi' }] }, { authorization: `Bearer ${token}` }, d);
    expect(chat.status).toBe(401);
    expect(getBalanceMicros(sub, d.store)).toBe(CREDIT1);
  });

  it('derives the subject from platform + accountToken', async () => {
    const d = deps();
    const res = await post('/v1/admin/revoke', { platform: 'apple', accountToken: 'acct-admin-1' }, admin, d);
    expect(res.body.subject).toBe(sub);
    expect(getTokenVersion(sub, d.store)).toBe(1);
  });

  it('refuses a body that names no well-formed subject', async () => {
    expect((await post('/v1/admin/revoke', { subject: 'nope' }, admin)).status).toBe(400);
    expect((await post('/v1/admin/revoke', {}, admin)).status).toBe(400);
  });
});

describe('GET /v1/admin/stats', () => {
  const ADMIN = 'a'.repeat(48);
  const admin = { authorization: `Bearer ${ADMIN}` };
  const get = (headers = {}, d = deps(), ip = '203.0.113.9') =>
    handleRequest({ method: 'GET', path: '/v1/admin/stats', headers, ip }, d);
  const byKey = (body) => Object.fromEntries(body.metrics.map(m => [m.key, m]));
  const chat = (token, d) =>
    post('/v1/chat', { messages: [{ role: 'user', content: 'hi' }] }, { authorization: `Bearer ${token}` }, d);

  beforeEach(() => override(config, { adminSecret: ADMIN }));

  it('does not exist unless a long admin secret is configured', async () => {
    override(config, { adminSecret: '' });
    expect((await get(admin)).status).toBe(404);
    override(config, { adminSecret: 'short' });
    expect((await get({ authorization: 'Bearer short' })).status).toBe(404);
  });

  it('refuses a wrong or missing secret', async () => {
    expect((await get({ authorization: `Bearer ${'b'.repeat(48)}` })).status).toBe(401);
    expect((await get()).status).toBe(401);
  });

  it('answers the generic envelope', async () => {
    const res = await get(admin);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['alerts', 'app', 'generatedAt', 'metrics', 'series', 'status', 'version']);
    expect(res.body.app).toBe('intention');
    expect(typeof res.body.version).toBe('string');
    expect(new Date(res.body.generatedAt).toISOString()).toBe(res.body.generatedAt);
    expect(['ok', 'degraded', 'down']).toContain(res.body.status);
    for (const m of res.body.metrics) {
      expect(Object.keys(m).sort()).toEqual(['key', 'label', 'unit', 'value', 'window']);
      expect(typeof m.value).toBe('number');
    }
    expect(res.body.series).toEqual([
      { key: 'payout_gbp_by_month', label: 'Income after store fees', unit: 'GBP', points: [] }
    ]);
    for (const a of res.body.alerts) expect(['info', 'warning', 'danger']).toContain(a.level);
  });

  it('prefers the Cloud Run revision as the version', async () => {
    vi.stubEnv('K_REVISION', 'intention-00042-abc');
    try {
      expect((await get(admin)).body.version).toBe('intention-00042-abc');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('counts accounts, credit, purchases and chat without leaking identifiers', async () => {
    const d = deps({ chatUsage: new ChatUsage() });
    // Google writes the record under the order id and the purchase token; it counts once.
    await post('/v1/entitlement/verify', { platform: 'google', receipt: { purchaseToken: 'ptoken-1' } }, {}, d);
    adjustBalance(subjectFor('apple', 'empty'), 0, d.store);
    const verified = await post('/v1/entitlement/verify', { platform: 'apple', receipt: 'r' }, {}, d);
    await chat(verified.body.token, d);
    await post('/v1/admin/revoke', { platform: 'apple', accountToken: 'acct-apple-1' }, admin, d);

    const res = await get(admin, d);
    const m = byKey(res.body);
    expect(m.accounts_total.value).toBe(3);
    expect(m.accounts_with_credit.value).toBe(2);
    expect(m.purchases_apple_24h.value).toBe(1);
    expect(m.purchases_google_24h).toMatchObject({ value: 1, window: '24h' });
    expect(m.purchases_apple_30d.value).toBe(1);
    expect(m.purchases_total.value).toBe(2);
    expect(m.revoked_accounts_total.value).toBe(1);
    // Two £1-tier sales (one per store) at the default 15% commissions.
    expect(m.sales_ex_vat_gbp_30d).toMatchObject({ value: 2, unit: 'GBP', window: '30d' });
    expect(m.store_fees_gbp_30d.value).toBe(0.3);
    expect(m.payout_gbp_30d.value).toBe(1.7);
    expect(m.credit_issued_gbp_30d.value).toBe(1.36);
    expect(m.llm_cost_if_used_gbp_30d.value).toBe(1.18);
    expect(m.margin_gbp_30d.value).toBe(0.52);
    expect(m.payout_gbp_total.value).toBe(1.7);
    expect(m.openai_exposure_gbp.value).toBeGreaterThan(0);
    expect(m.credit_liability_gbp.unit).toBe('GBP');
    expect(m.credit_liability_gbp.value).toBeGreaterThan(0);
    expect(m.chat_requests_24h.value).toBe(1);
    expect(m.chat_active_accounts_24h.value).toBe(1);
    expect(m.chat_input_tokens_24h.value).toBe(10);
    expect(m.chat_output_tokens_24h.value).toBe(10);

    const text = JSON.stringify(res.body);
    for (const secret of [subjectFor('apple', 'acct-apple-1'), 'txn-1', 'ptoken-1', 'order-1', verified.body.token]) {
      expect(text).not.toContain(secret);
    }
  });

  it('counts promo-code credit as given away, not sold', async () => {
    const d = deps({
      verifyGoogle: async () => ({
        productId: 'intention_coach_credit_1', creditId: 'ptoken-promo', purchaseToken: 'ptoken-promo',
        obfuscatedExternalAccountId: '', isPromo: true
      })
    });
    const redeemed = await post('/v1/entitlement/verify',
      { platform: 'google', receipt: { purchaseToken: 'ptoken-promo' }, accountToken: '11111111-2222-4333-8444-555555555555' }, {}, d);
    expect(redeemed.status).toBe(200);
    expect(getCreditRecord('google', 'ptoken-promo', d.store).promo).toBe(true);

    const m = byKey((await get(admin, d)).body);
    expect(m.promo_redemptions_30d.value).toBe(1);
    expect(m.promo_redemptions_total.value).toBe(1);
    expect(m.promo_credit_gbp_30d.value).toBeGreaterThan(0);
    expect(m.purchases_google_30d.value).toBe(0);
    expect(m.purchases_total.value).toBe(0);
    expect(m.sales_ex_vat_gbp_30d.value).toBe(0);
    expect(m.credit_issued_gbp_total.value).toBe(0);
  });

  it('upgrades the legacy guess: an old Google record without a GPA order id was a promo', () => {
    expect(isPromoRecord('google', { creditId: 'GPA.3312-1111-2222-33333' })).toBe(false);
    expect(isPromoRecord('google', { creditId: 'mmhgpldkk...token' })).toBe(true);
    expect(isPromoRecord('google', { creditId: 'order-1', promo: false })).toBe(false);
    expect(isPromoRecord('apple', { creditId: '2000000123' })).toBe(false);
    expect(isPromoRecord('apple', { creditId: '2000000123', promo: true })).toBe(true);
  });

  it('counts upstream LLM failures and warns when they dominate', async () => {
    const d = deps({ chatUsage: new ChatUsage(), callCoachLLM: async () => { throw new UpstreamError('Anthropic 500'); } });
    const verified = await post('/v1/entitlement/verify', { platform: 'apple', receipt: 'r' }, {}, d);
    for (let i = 0; i < 5; i++) await chat(verified.body.token, d);
    const res = await get(admin, d);
    expect(byKey(res.body).chat_upstream_errors_24h.value).toBe(5);
    expect(res.body.status).toBe('degraded');
    expect(res.body.alerts.some(a => a.level === 'warning' && /upstream/.test(a.message))).toBe(true);
  });

  it('is ok when the config is complete and degraded when it is not', async () => {
    const d = deps({ chatUsage: new ChatUsage() });
    override(config.apple, { issuerId: 'i', keyId: 'k', privateKey: 'p' });
    override(config.google, { clientEmail: 'e', privateKey: 'p', webhookSecret: 'w' });
    expect((await get(admin, d)).body.status).toBe('ok');
    override(config.google, { clientEmail: '' });
    const res = await get(admin, d);
    expect(res.body.status).toBe('degraded');
    expect(res.body.alerts.some(a => a.level === 'warning' && /Play/.test(a.message))).toBe(true);
  });

  it('is down, with no store metrics, when the store probe fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = new MemoryStore();
    broken.set = () => { throw new Error('disk gone'); };
    const res = await get(admin, deps({ store: broken }));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('down');
    expect(res.body.alerts[0].level).toBe('danger');
    expect(byKey(res.body).accounts_total).toBeUndefined();
    expect(byKey(res.body).chat_requests_24h).toBeDefined();
    expect(res.body.series).toEqual([]);
  });

  it('buckets monthly payout after store fees across contiguous UTC months', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-15T12:00:00Z'));
    const d = deps();

    // Paid £5 Apple sale at the very end of Nov 2025 UTC -> £4.25 after 15% fee.
    markCredited('apple', 'txn-nov', {
      creditId: 'txn-nov',
      productId: 'intention5pound',
      creditedAt: Date.parse('2025-11-30T23:59:59.999Z'),
      refunded: false
    }, d.store);
    // Paid £2 Google sale at the very start of Dec 2025 UTC, stored under both order id and purchase token (deduped) -> £1.70.
    const decRec = {
      creditId: 'GPA.1000-2000-3000-40001',
      productId: 'intention2pound',
      creditedAt: Date.parse('2025-12-01T00:00:00.000Z'),
      refunded: false
    };
    markCredited('google', 'GPA.1000-2000-3000-40001', decRec, d.store);
    markCredited('google', 'ptoken-dec', decRec, d.store);
    // Second paid £1 Apple sale in Dec 2025 -> +£0.85 (Dec total £2.55).
    markCredited('apple', 'txn-dec', {
      creditId: 'txn-dec',
      productId: 'intention1pound',
      creditedAt: Date.parse('2025-12-20T10:00:00Z'),
      refunded: false
    }, d.store);
    // Jan 2026 and Feb 2026 (current month) have no paid sales -> 0 each.

    // Excluded records: refunded, promo (explicit + legacy Google non-GPA), sandbox, unknown SKU, missing creditedAt.
    markCredited('apple', 'txn-refunded', {
      creditId: 'txn-refunded',
      productId: 'intention5pound',
      creditedAt: Date.parse('2025-10-10T00:00:00Z'),
      refunded: true,
      refundedAt: Date.parse('2025-10-11T00:00:00Z')
    }, d.store);
    markCredited('google', 'GPA.refunded-at-only', {
      creditId: 'GPA.refunded-at-only',
      productId: 'intention5pound',
      creditedAt: Date.parse('2026-01-05T00:00:00Z'),
      refundedAt: Date.parse('2026-01-06T00:00:00Z')
    }, d.store);
    markCredited('apple', 'txn-promo', {
      creditId: 'txn-promo',
      productId: 'intention5pound',
      creditedAt: Date.parse('2025-09-01T00:00:00Z'),
      promo: true
    }, d.store);
    markCredited('google', 'legacy-promo-token', {
      creditId: 'legacy-promo-token',
      productId: 'intention5pound',
      creditedAt: Date.parse('2026-01-12T00:00:00Z')
    }, d.store);
    markCredited('apple', 'txn-sandbox', {
      creditId: 'txn-sandbox',
      productId: 'intention5pound',
      creditedAt: Date.parse('2026-01-15T00:00:00Z'),
      environment: 'sandbox'
    }, d.store);
    markCredited('apple', 'txn-unknown-sku', {
      creditId: 'txn-unknown-sku',
      productId: 'not_a_real_sku',
      creditedAt: Date.parse('2025-08-01T00:00:00Z')
    }, d.store);
    markCredited('apple', 'txn-no-timestamp', {
      creditId: 'txn-no-timestamp',
      productId: 'intention5pound',
      refunded: false
    }, d.store);

    const res = await get(admin, d);
    expect(res.status).toBe(200);
    expect(res.body.series).toEqual([
      {
        key: 'payout_gbp_by_month',
        label: 'Income after store fees',
        unit: 'GBP',
        points: [
          { month: '2025-11', value: 4.25 },
          { month: '2025-12', value: 2.55 },
          { month: '2026-01', value: 0 },
          { month: '2026-02', value: 0 }
        ]
      }
    ]);
    // Totals still include the undated paid sale (+4.25) while the monthly series omits it.
    expect(byKey(res.body).payout_gbp_total.value).toBe(11.05);
  });

  it('returns a single point when the only sales are in the current UTC month and respects custom commissions', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-18T09:00:00Z'));
    override(config.storeCommission, { apple: 0.3, google: 0.15 });
    const d = deps();

    markCredited('apple', 'txn-1', {
      creditId: 'txn-1',
      productId: 'intention5pound',
      creditedAt: Date.parse('2026-11-02T08:00:00Z'),
      refunded: false
    }, d.store);
    markCredited('google', 'GPA.1', {
      creditId: 'GPA.1',
      productId: 'intention1pound',
      creditedAt: Date.parse('2026-11-10T18:00:00Z'),
      refunded: false
    }, d.store);

    const res = await get(admin, d);
    // £5 * 0.70 + £1 * 0.85 = £3.50 + £0.85 = £4.35
    expect(res.body.series).toEqual([
      {
        key: 'payout_gbp_by_month',
        label: 'Income after store fees',
        unit: 'GBP',
        points: [{ month: '2026-11', value: 4.35 }]
      }
    ]);
  });

  it('returns an empty points array when the only records lack creditedAt or are excluded', async () => {
    const d = deps();
    markCredited('apple', 'txn-no-ts', { creditId: 'txn-no-ts', productId: 'intention5pound' }, d.store);
    markCredited('apple', 'txn-sbx', { creditId: 'txn-sbx', productId: 'intention5pound', creditedAt: Date.now(), environment: 'sandbox' }, d.store);

    const res = await get(admin, d);
    expect(res.body.series).toEqual([
      { key: 'payout_gbp_by_month', label: 'Income after store fees', unit: 'GBP', points: [] }
    ]);
  });

  it('is rate limited per IP at 120 an hour', async () => {
    const d = deps();
    for (let i = 0; i < 120; i++) expect((await get(admin, d)).status).toBe(200);
    expect((await get(admin, d)).status).toBe(429);
    expect((await get(admin, d, '198.51.100.1')).status).toBe(200);
  });
});

describe('POST /v1/entitlement/delete', () => {
  const owner = subjectFor('google', 'acct-google-1');
  const buy = async (d) => {
    await post('/v1/entitlement/verify', { platform: 'google', receipt: { purchaseToken: 'ptoken-1' } }, {}, d);
  };

  it('forgets the balance, unlinks purchases, drops matching reports and revokes tokens', async () => {
    const d = deps();
    await buy(d);
    expect(getBalanceMicros(owner, d.store)).toBeGreaterThan(0);
    const tvBefore = getTokenVersion(owner, d.store);
    d.reports.add({ id: 'r1', reported: 'x', subject: owner });
    d.reports.add({ id: 'r2', reported: 'y', subject: 'someone-else' });

    const res = await post('/v1/entitlement/delete', { platform: 'google', accountToken: 'acct-google-1' }, {}, d);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deleted: true, reports: 1 });
    expect(res.body.purchases).toBeGreaterThan(0);
    expect(getBalanceMicros(owner, d.store)).toBe(0);
    expect(getTokenVersion(owner, d.store)).toBe(tvBefore + 1);
    expect(d.reports.records.map(r => r.id)).toEqual(['r2']);
    const rec = getCreditRecord('google', 'order-1', d.store);
    expect(rec.subject).toBeNull();
    expect(rec.purchaseToken).toBeUndefined();

    // Gone from recovery, and the receipt cannot mint the credit again.
    expect((await post('/v1/entitlement/recover', { platform: 'google', accountToken: 'acct-google-1' }, {}, d)).status).toBe(404);
    await buy(d);
    expect(getBalanceMicros(owner, d.store)).toBe(0);
  });

  it('is satisfied, but charged as a miss, when nothing is on file', async () => {
    const d = deps();
    for (let i = 0; i < 10; i++) {
      const res = await post('/v1/entitlement/delete', { platform: 'google', accountToken: `nobody-${i}-uuid` }, {}, d);
      expect(res.body.deleted).toBe(false);
    }
    expect((await post('/v1/entitlement/delete', { platform: 'google', accountToken: 'nobody-x-uuid' }, {}, d)).status).toBe(429);
  });

  it('refuses a malformed request', async () => {
    expect((await post('/v1/entitlement/delete', { platform: 'web', accountToken: 'acct-google-1' })).status).toBe(400);
    expect((await post('/v1/entitlement/delete', { platform: 'google', accountToken: 'x' })).status).toBe(400);
  });
});

describe('FileReportStore.forget', () => {
  it('rewrites both generations without the subject', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'int-reports-')), 'reports.jsonl');
    const reports = new FileReportStore(file, { maxBytes: 200 });
    reports.add({ id: 'a', subject: 's1', reported: 'x'.repeat(40) });
    reports.add({ id: 'b', subject: 's2', reported: 'x'.repeat(40) });
    reports.add({ id: 'c', subject: 's1', reported: 'x'.repeat(40) });
    expect(reports.forget('s1')).toBe(2);
    const all = [file, `${file}.1`].filter(existsSync).map(f => readFileSync(f, 'utf8')).join('');
    expect(all).toContain('"id":"b"');
    expect(all).not.toContain('"s1"');
  });
});

// ---- OpenAI Workload Identity Federation ------------------------------------

describe('OpenAI Workload Identity Federation', () => {
  const silent = { warn() {}, error() {} };
  const wifCfg = {
    identityProviderId: 'idp_test123',
    serviceAccountId: 'user-test456',
    audience: 'https://api.openai.com',
    metadataUrl: 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity',
    tokenUrl: 'https://auth.openai.com/oauth/token'
  };

  beforeEach(() => resetOpenAiWifCache());
  afterEach(() => resetOpenAiWifCache());

  it('assertBootConfig and configAlerts accept OpenAI WIF without a static API key', () => {
    override(config.llm, { provider: 'openai', apiKey: '' });
    override(config.llm.wif, wifCfg);
    expect(assertBootConfig(silent)).toBe(true);
    expect(configAlerts().some(a => /INTENTION_LLM_API_KEY/.test(a.message))).toBe(false);
  });

  it('rejects partial WIF or WIF on non-OpenAI provider when API key is missing', () => {
    override(config.llm, { provider: 'openai', apiKey: '' });
    override(config.llm.wif, { identityProviderId: 'idp_only', serviceAccountId: '' });
    expect(assertBootConfig(silent)).toBe(false);
    expect(configAlerts().some(a => /INTENTION_LLM_API_KEY/.test(a.message))).toBe(true);

    override(config.llm, { provider: 'anthropic', apiKey: '' });
    override(config.llm.wif, wifCfg);
    expect(assertBootConfig(silent)).toBe(false);
  });

  it('exchanges a GCP metadata OIDC token, caches it, and refreshes near expiry', async () => {
    override(config.llm, { provider: 'openai', apiKey: '' });
    override(config.llm.wif, wifCfg);

    let exchangeCount = 0;
    const fetch = vi.fn(async (url, init = {}) => {
      if (url.startsWith(wifCfg.metadataUrl)) {
        expect(url).toContain('audience=https%3A%2F%2Fapi.openai.com');
        expect(url).toContain('format=full');
        expect(init.headers['Metadata-Flavor']).toBe('Google');
        return { ok: true, text: async () => `gcp-oidc-jwt-${exchangeCount + 1}\n` };
      }
      if (url === wifCfg.tokenUrl) {
        exchangeCount += 1;
        const body = JSON.parse(init.body);
        expect(body).toEqual({
          grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
          subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
          subject_token: `gcp-oidc-jwt-${exchangeCount}`,
          identity_provider_id: wifCfg.identityProviderId,
          service_account_id: wifCfg.serviceAccountId
        });
        return { ok: true, json: async () => ({ access_token: `oa-token-${exchangeCount}`, expires_in: 3600 }) };
      }
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: init.headers.authorization } }], usage: {} }) };
    });
    vi.stubGlobal('fetch', fetch);

    let clock = 1_000_000;
    const now = () => clock;

    const r1 = await callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] }, { provider: 'openai', now });
    expect(r1.text).toBe('Bearer oa-token-1');
    expect(exchangeCount).toBe(1);

    // Second call within TTL reuses cached token without hitting metadata or auth.openai.com.
    clock += 10 * 60 * 1000;
    const r2 = await callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] }, { provider: 'openai', now });
    expect(r2.text).toBe('Bearer oa-token-1');
    expect(exchangeCount).toBe(1);

    // Within 60s of expiry triggers a fresh exchange.
    clock += 50 * 60 * 1000;
    const r3 = await callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] }, { provider: 'openai', now });
    expect(r3.text).toBe('Bearer oa-token-2');
    expect(exchangeCount).toBe(2);
  });

  it('retries once with a freshly exchanged token on OpenAI 401', async () => {
    override(config.llm, { provider: 'openai', apiKey: '' });
    override(config.llm.wif, wifCfg);

    let exchangeCount = 0;
    let chatCalls = 0;
    const fetch = vi.fn(async (url, init = {}) => {
      if (url.startsWith(wifCfg.metadataUrl)) return { ok: true, text: async () => 'gcp-jwt' };
      if (url === wifCfg.tokenUrl) {
        exchangeCount += 1;
        return { ok: true, json: async () => ({ access_token: `oa-token-${exchangeCount}`, expires_in: 3600 }) };
      }
      chatCalls += 1;
      if (chatCalls === 1) return { ok: false, status: 401 };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: init.headers.authorization } }], usage: {} }) };
    });
    vi.stubGlobal('fetch', fetch);

    const res = await callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] }, { provider: 'openai' });
    expect(res.text).toBe('Bearer oa-token-2');
    expect(exchangeCount).toBe(2);
    expect(chatCalls).toBe(2);
  });

  it('surfaces metadata and token exchange failures as UpstreamError 502', async () => {
    override(config.llm, { provider: 'openai', apiKey: '' });
    override(config.llm.wif, wifCfg);

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500 })));
    await expect(
      callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] }, { provider: 'openai' })
    ).rejects.toMatchObject({ status: 502, message: /GCP metadata identity token 500/ });

    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (url.startsWith(wifCfg.metadataUrl)) return { ok: true, text: async () => 'gcp-jwt' };
      return { ok: false, status: 403 };
    }));
    await expect(
      callCoachLLM({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] }, { provider: 'openai' })
    ).rejects.toMatchObject({ status: 502, message: /OpenAI token exchange 403/ });
  });
});

describe('Google Play keyless Cloud Run metadata / IAM impersonation auth', () => {
  const silent = { warn() {}, error() {} };

  beforeEach(() => resetGoogleAccessTokenCache());
  afterEach(() => resetGoogleAccessTokenCache());

  it('assertBootConfig and configAlerts accept impersonation without GOOGLE_PRIVATE_KEY', () => {
    override(config.google, {
      clientEmail: '',
      privateKey: '',
      useMetadataAuth: false,
      impersonateServiceAccount: 'intention-backend-billing@intention-app-mis.iam.gserviceaccount.com'
    });
    expect(assertBootConfig(silent)).toBe(true);
    expect(configAlerts().some(a => /Play Developer API/.test(a.message))).toBe(false);
  });

  it('exchanges Cloud Run metadata token via IAM generateAccessToken and verifies purchase', async () => {
    const sa = 'intention-backend-billing@intention-app-mis.iam.gserviceaccount.com';
    override(config, { allowUnverifiedReceipts: false });
    override(config.google, {
      clientEmail: '',
      privateKey: '',
      useMetadataAuth: false,
      impersonateServiceAccount: sa,
      metadataTokenUrl: 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      iamCredentialsBaseUrl: 'https://iamcredentials.googleapis.com'
    });

    const calls = [];
    const fetch = vi.fn(async (url, init = {}) => {
      calls.push({ url, init });
      if (url.startsWith('http://metadata.google.internal/')) {
        expect(init.headers['Metadata-Flavor']).toBe('Google');
        return { ok: true, json: async () => ({ access_token: 'meta-tok', expires_in: 3600 }) };
      }
      if (url.startsWith('https://iamcredentials.googleapis.com/')) {
        expect(url).toContain(encodeURIComponent(sa));
        expect(init.headers.authorization).toBe('Bearer meta-tok');
        expect(JSON.parse(init.body)).toEqual({ scope: ['https://www.googleapis.com/auth/androidpublisher'] });
        return {
          ok: true,
          json: async () => ({
            accessToken: 'impersonated-play-token',
            expireTime: new Date(Date.now() + 3600_000).toISOString()
          })
        };
      }
      expect(url).toContain('androidpublisher.googleapis.com');
      expect(init.headers.authorization).toBe('Bearer impersonated-play-token');
      return {
        ok: true,
        json: async () => ({
          purchaseState: 0,
          consumptionState: 0,
          orderId: 'GPA.1234-5678',
          obfuscatedExternalAccountId: 'acct-uuid-1'
        })
      };
    });
    vi.stubGlobal('fetch', fetch);

    const verified = await verifyGooglePurchase({ purchaseToken: 'ptok-1', productId: 'intention1pound' });
    expect(verified.creditId).toBe('GPA.1234-5678');
    expect(calls.length).toBe(3);

    // Second call reuses the cached impersonated token without hitting metadata or IAM again.
    const verified2 = await verifyGooglePurchase({ purchaseToken: 'ptok-2', productId: 'intention1pound' });
    expect(verified2.creditId).toBe('GPA.1234-5678');
    expect(calls.length).toBe(4);
  });

  it('uses metadata token directly when GOOGLE_USE_METADATA_AUTH is set without impersonation', async () => {
    override(config, { allowUnverifiedReceipts: false });
    override(config.google, {
      clientEmail: '',
      privateKey: '',
      useMetadataAuth: true,
      impersonateServiceAccount: '',
      metadataTokenUrl: 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      iamCredentialsBaseUrl: 'https://iamcredentials.googleapis.com'
    });

    const fetch = vi.fn(async (url, init = {}) => {
      if (url.startsWith('http://metadata.google.internal/')) {
        expect(url).toContain('scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fandroidpublisher');
        return { ok: true, json: async () => ({ access_token: 'direct-play-token', expires_in: 3600 }) };
      }
      expect(init.headers.authorization).toBe('Bearer direct-play-token');
      return {
        ok: true,
        json: async () => ({
          purchaseState: 0,
          consumptionState: 0,
          orderId: 'GPA.9999',
          obfuscatedExternalAccountId: 'acct-uuid-2'
        })
      };
    });
    vi.stubGlobal('fetch', fetch);

    const verified = await verifyGooglePurchase({ purchaseToken: 'ptok-direct', productId: 'intention1pound' });
    expect(verified.creditId).toBe('GPA.9999');
  });
});
