// Credit surviving an uninstall on a phone with Android backup off: the page's
// own billing code against the server's own handler, with nothing carried over
// between installs except what the device can work out again.

import { describe, it, expect } from 'vitest';
import { webcrypto } from 'node:crypto';
import { loadSource } from './load.js';

process.env.INTENTION_TOKEN_SECRET ||= 'reinstall-test-secret-that-is-long-enough';
const { handleRequest } = await import('../server/src/app.js');
const { MemoryStore, adjustBalance, getBalanceMicros, linkRecovery, recoverySubjects } = await import('../server/src/store.js');
const { RateLimiter } = await import('../server/src/ratelimit.js');
const { signToken, subjectFor } = await import('../server/src/tokens.js');
const { config } = await import('../server/src/config.js');

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36';
const DERIVED = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb';
const OTHER_DEVICE = 'cccccccc-1111-4222-8333-dddddddddddd';
const RANDOM = '99999999-1111-4222-8333-eeeeeeeeeeee';
const MONEY = 5_000_000;

const server = () => ({ store: new MemoryStore(), rateLimiter: new RateLimiter() });
const post = (d, path, body, headers = {}, ip = '203.0.113.9') =>
  handleRequest({ method: 'POST', path, headers, body, ip }, d);
const tokenFor = (subject) => signToken({ sub: subject, platform: 'google', tv: 0 }, config.tokenSecret, 60_000);

// One install: its own storage, talking to `d`.
function install(d, { accountToken, recovery, entitlement = null, route = 'locked', old = false }) {
  const calls = [];
  const stored = { entitlement };
  const win = {
    navigator: { userAgent: ANDROID_UA },
    addEventListener() {},
    intentionBilling: { accountToken: (cb) => cb({ token: accountToken, ...(recovery ? { recovery } : {}) }) }
  };
  const ctx = loadSource(['providers.js', 'billing.js', 'options-access.js'], {
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      const body = JSON.parse(init.body);
      calls.push({ path, body });
      const res = await post(d, path, body, init.headers);
      const out = { ...res.body };
      if (old) delete out.recoveryLinked;
      return { ok: res.status === 200, status: res.status, json: async () => out };
    },
    extraGlobals: {
      window: win, navigator: win.navigator, crypto: webcrypto, TextEncoder,
      document: { getElementById: () => null },
      getConfig: async () => ({}),
      refreshCreditChip: async () => {},
      HAS_APP_BLOCKING: true,
      sendBg: async (m) => {
        if (m.action === 'mergeEntitlement') stored.entitlement = { ...(stored.entitlement || {}), ...m.entitlement };
        if (m.action === 'saveEntitlement') stored.entitlement = m.entitlement;
        return { ok: true, entitlement: stored.entitlement };
      }
    }
  });
  return { calls, stored, open: () => ctx.reconcileEntitlement(stored.entitlement, route), ctx };
}

describe('credit after an uninstall with backup off', () => {
  it('comes back by itself on an install that made its id from the device', async () => {
    const d = server();
    adjustBalance(subjectFor('google', DERIVED), MONEY, d.store);
    const back = await install(d, { accountToken: DERIVED, recovery: DERIVED }).open();
    expect(back).toMatchObject({ active: true, balanceMicros: MONEY });
  });

  it('comes back for an existing install that held credit under a random id', async () => {
    const d = server();
    const subject = subjectFor('google', RANDOM);
    adjustBalance(subject, MONEY, d.store);

    // The update arrives; settings is opened once.
    const before = install(d, {
      accountToken: RANDOM, recovery: DERIVED, route: 'hosted', entitlement: { active: true, source: 'google', token: tokenFor(subject) }
    });
    await before.open();
    expect(before.stored.entitlement.recoveryLinked).toBe(true);
    await before.open();
    expect(before.calls).toHaveLength(1);
    expect(getBalanceMicros(subject, d.store)).toBe(MONEY);

    // Uninstalled. All that is left is the id the device derives.
    const back = await install(d, { accountToken: DERIVED, recovery: DERIVED }).open();
    expect(back).toMatchObject({ active: true, balanceMicros: MONEY });
  });

  it('asks an older backend once a day, not on every open', async () => {
    const d = server();
    const subject = subjectFor('google', RANDOM);
    adjustBalance(subject, MONEY, d.store);
    const page = install(d, {
      accountToken: RANDOM, recovery: DERIVED, route: 'hosted', old: true, entitlement: { active: true, source: 'google', token: tokenFor(subject) }
    });
    await page.open();
    await page.open();
    expect(page.calls).toHaveLength(1);
    expect(page.stored.entitlement.recoveryLinked).toBe(false);
  });

  it('sends nothing on a custom key, in normal mode, or without a device id', async () => {
    const d = server();
    const entitlement = { active: true, source: 'google', token: 't' };
    for (const over of [{ route: 'byok' }, { route: 'disabled' }, { route: 'hosted', recovery: '' }]) {
      const page = install(d, { accountToken: RANDOM, recovery: DERIVED, entitlement, ...over });
      await page.open();
      expect(page.calls).toHaveLength(0);
    }
  });
});

describe('recovery links on the server', () => {
  const mine = subjectFor('google', RANDOM);
  const theirs = subjectFor('google', OTHER_DEVICE);
  const recover = (d, body) => post(d, '/v1/entitlement/recover', { platform: 'google', ...body });

  it('cannot be used to claim another device\'s balance', async () => {
    const d = server();
    adjustBalance(theirs, MONEY, d.store);
    adjustBalance(mine, 1000, d.store);
    // No proof, no link: a forged token, and recover, which never links.
    expect((await post(d, '/v1/entitlement/refresh', { token: 'forged', recoveryToken: DERIVED })).status).toBe(401);
    await recover(d, { accountToken: RANDOM, recoveryToken: DERIVED });
    expect(recoverySubjects(subjectFor('google', DERIVED), d.store)).toEqual([]);
    // With proof, only the caller's own balance can be linked.
    await post(d, '/v1/entitlement/refresh', { token: tokenFor(mine), recoveryToken: DERIVED });
    expect(recoverySubjects(subjectFor('google', DERIVED), d.store)).toEqual([mine]);
    expect((await recover(d, { accountToken: DERIVED })).body.balanceMicros).toBe(1000);
  });

  it('counts a miss once and still locks a guesser out', async () => {
    const d = server();
    for (let i = 0; i < 10; i++) {
      expect((await recover(d, { accountToken: `${RANDOM.slice(0, -1)}${i}`, recoveryToken: DERIVED })).status).toBe(404);
    }
    expect((await recover(d, { accountToken: RANDOM })).status).toBe(429);
  });

  it('links on a purchase, and keeps the bare id out of the ledger', async () => {
    const d = { ...server(), consumeGoogle: async () => {}, verifyGoogle: async () => ({
      productId: 'intention1pound', creditId: 'GPA.1', purchaseToken: 'p1', obfuscatedExternalAccountId: RANDOM
    }) };
    const res = await post(d, '/v1/entitlement/verify', { platform: 'google', receipt: {}, recoveryToken: DERIVED });
    expect(res.body.recoveryLinked).toBe(true);
    expect((await recover(d, { accountToken: DERIVED })).body.balanceMicros).toBe(res.body.balanceMicros);
    expect(JSON.stringify([...d.store.map])).not.toContain(DERIVED);
  });

  it('answers an older app exactly as before', async () => {
    const d = server();
    adjustBalance(mine, MONEY, d.store);
    const res = await post(d, '/v1/entitlement/refresh', { token: tokenFor(mine) });
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('recoveryLinked');
  });

  it('never drops a link to money, and never lets an empty balance hide one', async () => {
    const d = server();
    const hash = subjectFor('google', DERIVED);
    for (const s of ['a', 'b', 'c', 'd', 'e']) {
      adjustBalance(s, s === 'c' ? 0 : MONEY, d.store);
      linkRecovery(hash, s, d.store);
    }
    adjustBalance('f', MONEY, d.store);
    adjustBalance('g', MONEY, d.store);
    expect(linkRecovery(hash, 'f', d.store)).toBe(true);
    expect(linkRecovery(hash, 'g', d.store)).toBe(false);
    expect(recoverySubjects(hash, d.store)).toEqual(['a', 'b', 'd', 'e', 'f']);
    adjustBalance(hash, 0, d.store);
    expect((await recover(d, { accountToken: DERIVED })).body.balanceMicros).toBe(MONEY);
  });

  it('deletes a linked balance, and the link with it', async () => {
    const d = server();
    adjustBalance(mine, MONEY, d.store);
    linkRecovery(subjectFor('google', DERIVED), mine, d.store);
    const res = await post(d, '/v1/entitlement/delete', { platform: 'google', accountToken: DERIVED });
    expect(res.body.deleted).toBe(true);
    expect(getBalanceMicros(mine, d.store)).toBe(0);
    expect([...d.store.map.keys()].filter(k => k.startsWith('recovery:'))).toEqual([]);
  });
});
