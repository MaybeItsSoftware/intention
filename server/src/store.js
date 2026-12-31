import { readFileSync, writeSync, renameSync, openSync, fsyncSync, closeSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config, findTopUp, creditMicrosForTopUp } from './config.js';
import { logEvent } from './log.js';

// Small pieces of server state: the coaching-credit balance ledger, the
// idempotency record that stops a top-up being credited twice, and the
// one-time codes that link a browser to credit bought in a mobile app.
//
// Two backings share one four-method interface. MemoryStore (the default —
// tests and local dev stay hermetic, no file appears) keeps everything in a
// Map and loses it on restart. FileStore layers synchronous persistence on
// top, selected by INTENTION_STATE_FILE, so a redeploy no longer wipes paid
// balances and re-arms every store receipt for re-crediting.
//
// THE GOVERNING CONSTRAINT: all four methods are synchronous, and callers
// depend on that — chatEndpoint's balance reservation and creditTopUp's
// check-then-set are only race-free because there is no await between the
// check and the write (see reservations.js). Any replacement backing that
// forces callers to become async silently reopens those races. If this ever
// outgrows one process, the swap target is a synchronous embedded store
// (node:sqlite's DatabaseSync), not Redis.

// A durable write that did not land. Thrown only after the in-memory change
// has been rolled back, so memory and disk still agree; app.js answers it with
// a 503, which every client already treats as "try again".
export class StoreError extends Error {
  constructor(message, cause) {
    super(message);
    this.code = 'store_unavailable';
    this.cause = cause;
  }
}

export class MemoryStore {
  constructor() {
    this.map = new Map();
  }

  // Run several mutations as one unit. In memory there is nothing that can
  // fail halfway, so this is just a call; FileStore overrides it to persist
  // once at the end and roll every change back if that persist fails.
  batch(fn) {
    return fn();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (entry.expiresAt && entry.expiresAt < Date.now()) {
      this.map.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key, value, ttlMs) {
    this.map.set(key, { value, expiresAt: ttlMs ? Date.now() + ttlMs : 0 });
  }

  delete(key) {
    this.map.delete(key);
  }

  increment(key, ttlMs) {
    const current = Number(this.get(key) || 0) + 1;
    const existing = this.map.get(key);
    // Keep the original window: re-stamping the TTL on every message would
    // turn a daily cap into a rolling one that never resets under load.
    this.set(key, current, existing && existing.expiresAt ? existing.expiresAt - Date.now() : ttlMs);
    return current;
  }

  // Drop every expired entry. get() already evicts one on the way past, but
  // only for a key somebody comes back to ask about — so a key written once
  // and never read again stays in the Map for the life of the process. That is
  // fine for the durable store (FileStore.persist filters on every write, and
  // its keys are mostly permanent anyway) and not fine for the rate limiter,
  // whose keys are per-IP and unbounded: one entry per address ever seen,
  // never released. Callers decide when to pay for it; see ratelimit.js.
  sweep(now = Date.now()) {
    let removed = 0;
    for (const [key, entry] of this.map) {
      if (entry.expiresAt && entry.expiresAt < now) {
        this.map.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  get size() {
    return this.map.size;
  }

  // Live keys starting with `prefix`. Only forgetSubject below needs it: the
  // purchase records are keyed by store transaction, not by subject, so
  // finding a subject's means walking them. Rare and operator-scale, so a
  // scan is fine.
  keysWithPrefix(prefix, now = Date.now()) {
    const keys = [];
    for (const [key, entry] of this.map) {
      if (entry.expiresAt && entry.expiresAt < now) continue;
      if (key.startsWith(prefix)) keys.push(key);
    }
    return keys;
  }
}

// Durable variant: the in-memory Map stays the authoritative synchronous
// read/write path (preserving the constraint above), and every mutation is
// flushed to disk before the call returns — write temp, fsync, rename, so the
// file on disk is always either the old state or the new one, never partial.
//
// Synchronous-on-every-mutation is affordable because the durable store only
// ever sees rare writes: purchases, refunds, one deduction per chat message.
// High-churn counters (rate limiting) and anything an unauthenticated caller
// can write at will (coach reports — see reports.js) must stay out of it:
// every write re-serialises the whole ledger.
//
// Memory and disk never disagree. A mutation used to land in the Map first
// and then throw if the flush failed, leaving memory ahead of disk: a credit
// record the process believed in, a balance it did not have, and both gone on
// the next restart. Now every mutation runs inside batch(), which journals the
// prior value of each key it touches and puts them all back if the flush
// fails, then throws StoreError. Callers that write several keys for one
// event (a credit, a refund) wrap them in a single batch, so the event lands
// whole or not at all.
export class FileStore extends MemoryStore {
  constructor(filePath) {
    super();
    this.filePath = filePath;
    this.journal = null;
    mkdirSync(dirname(filePath), { recursive: true });
    this.load();
  }

  load() {
    let raw;
    try {
      raw = readFileSync(this.filePath, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return; // first boot on a fresh volume
      throw e;
    }
    // A parse failure throws and stops boot on purpose: starting empty would
    // silently zero balances and re-arm every receipt — the exact failure
    // this store exists to prevent. The atomic write below means the file is
    // never half-written by us, so corruption here needs an operator anyway.
    const entries = JSON.parse(raw);
    const now = Date.now();
    for (const { key, value, expiresAt } of entries) {
      if (expiresAt && expiresAt < now) continue;
      this.map.set(key, { value, expiresAt: expiresAt || 0 });
    }
  }

  persist() {
    const now = Date.now();
    const entries = [];
    for (const [key, entry] of this.map) {
      if (entry.expiresAt && entry.expiresAt < now) continue;
      entries.push({ key, value: entry.value, expiresAt: entry.expiresAt || 0 });
    }
    const tmp = `${this.filePath}.tmp`;
    const fd = openSync(tmp, 'w');
    try {
      writeSync(fd, JSON.stringify(entries));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.filePath);
    // fsync the directory too, or the rename itself can be lost on power cut.
    try {
      const dirFd = openSync(dirname(this.filePath), 'r');
      fsyncSync(dirFd);
      closeSync(dirFd);
    } catch (e) {} // not supported on some platforms; rename already landed
  }

  batch(fn) {
    // Nested batches join the outermost one: one flush, one rollback unit.
    if (this.journal) return fn();
    this.journal = new Map();
    try {
      const result = fn();
      try {
        this.persist();
      } catch (e) {
        throw new StoreError(`state file write failed: ${e?.message || e}`, e);
      }
      return result;
    } catch (e) {
      // Whatever failed — the flush, or fn itself partway through — restore
      // every touched key to exactly what it was, including absent. A throw
      // from fn keeps its own type: it is a bug or a rejection, not a disk.
      for (const [key, previous] of this.journal) {
        if (previous === undefined) this.map.delete(key);
        else this.map.set(key, previous);
      }
      logEvent('store_rollback', { keys: this.journal.size, error: String(e?.message || e) });
      throw e;
    } finally {
      this.journal = null;
    }
  }

  touch(key) {
    if (this.journal && !this.journal.has(key)) this.journal.set(key, this.map.get(key));
  }

  set(key, value, ttlMs) {
    this.batch(() => {
      this.touch(key);
      super.set(key, value, ttlMs);
    });
  }

  delete(key) {
    this.batch(() => {
      this.touch(key);
      super.delete(key);
    });
  }

  // MemoryStore.increment writes through this.set, which journals the key;
  // the batch around it just makes that one flush rather than two.
  increment(key, ttlMs) {
    return this.batch(() => super.increment(key, ttlMs));
  }
}

// For callers handed an arbitrary backing (tests inject their own): batch when
// the backing can, plain call when it can't.
export function inBatch(backing, fn) {
  return typeof backing?.batch === 'function' ? backing.batch(fn) : fn();
}

export const store = config.stateFile ? new FileStore(config.stateFile) : new MemoryStore();

// ---- Coaching-credit balance ----------------------------------------------
//
// Balance is microGBP (1,000,000 = £1.00) and never expires — unlike the old
// daily quota, there's no calendar window to reset. Can go negative by the
// cost of one message (the exact cost isn't known until the LLM responds);
// that's expected prepaid-metering behaviour, not a bug.

export function balanceKey(subject) {
  return `balance:${subject}`;
}

export function getBalanceMicros(subject, backing = store) {
  return Number(backing.get(balanceKey(subject)) || 0);
}

// Presence, not value. A subject who has spent right down to exactly 0 still
// has a record here — adjustBalance always writes — and must still be able to
// recover, or their next top-up would land in a second, freshly-hashed balance
// and the credit they just bought would look like it vanished. A UUID nobody
// has ever purchased under has no record at all, which is the only thing
// /v1/entitlement/recover is allowed to distinguish.
export function hasBalanceRecord(subject, backing = store) {
  const record = backing.get(balanceKey(subject));
  return record !== null && record !== undefined;
}

// ---- Recovery links --------------------------------------------------------
//
// Android has nothing an app can keep across an uninstall when the phone's
// backup is off, but it can work the same id out again: BillingManager.kt
// derives one from ANDROID_ID, which only our own signing key on that device
// can read. New installs use it as their account id and need nothing here. An
// install that already holds credit under a random id is linked from the
// derived one, so the next reinstall finds it.
//
// Keyed by the hash of the derived id (subjectFor), never the id. A list, not
// one subject: a device can end up with two balances, and replacing one link
// with the other would strand whichever lost.
const RECOVERY_KEY = 'recovery:';
const MAX_RECOVERY_LINKS = 5;

export function recoverySubjects(recoveryHash, backing = store) {
  const linked = backing.get(RECOVERY_KEY + recoveryHash);
  return Array.isArray(linked) ? linked : [];
}

// The caller must already have proved `subject` is theirs. Writes only when
// the link is new: every set() rewrites the whole ledger.
export function linkRecovery(recoveryHash, subject, backing = store) {
  const linked = recoverySubjects(recoveryHash, backing);
  if (linked.includes(subject)) return true;
  if (!hasBalanceRecord(subject, backing)) return false;
  const kept = [...linked];
  if (kept.length >= MAX_RECOVERY_LINKS) {
    // Only ever a spent balance's place; never drop a link to money.
    const spent = kept.findIndex(s => getBalanceMicros(s, backing) <= 0);
    if (spent < 0) return false;
    kept.splice(spent, 1);
  }
  backing.set(RECOVERY_KEY + recoveryHash, [...kept, subject], null);
  return true;
}

function forgetRecoveryLinks(subject, backing) {
  const keys = typeof backing.keysWithPrefix === 'function' ? backing.keysWithPrefix(RECOVERY_KEY) : [];
  for (const key of keys) {
    const linked = backing.get(key);
    if (!Array.isArray(linked) || !linked.includes(subject)) continue;
    const kept = linked.filter(s => s !== subject);
    if (kept.length) backing.set(key, kept, null);
    else backing.delete(key);
  }
}

export function adjustBalance(subject, deltaMicros, backing = store) {
  const next = Number(backing.get(balanceKey(subject)) || 0) + deltaMicros;
  backing.set(balanceKey(subject), next, null);
  // The audit line lives here, in the one place every credit movement passes
  // through — top-ups, chat deductions and refund clawbacks all leave a trail.
  logEvent('balance_adjust', { subject, deltaMicros, balanceMicros: next });
  return next;
}

// ---- Sandbox credit ledger --------------------------------------------------
//
// How much of a subject's balance came from sandbox purchases, which are free
// and repeatable and so have to be capped (config.sandboxCreditCapMicros). Its
// own counter rather than a scan of the credit records: the cap is a running
// total consulted on every top-up, and it must not quietly reset if a record
// is ever pruned. Deliberately never decremented on refund — a sandbox refund
// costs the buyer nothing, so letting it restore headroom would hand back an
// unlimited faucet one refund at a time.

export function sandboxCreditKey(subject) {
  return `sandboxCredit:${subject}`;
}

export function getSandboxCreditMicros(subject, backing = store) {
  return Number(backing.get(sandboxCreditKey(subject)) || 0);
}

export function addSandboxCreditMicros(subject, micros, backing = store) {
  const next = getSandboxCreditMicros(subject, backing) + micros;
  backing.set(sandboxCreditKey(subject), next, null);
  return next;
}

// The same ledger summed across every subject, per UTC day — the bound the
// per-subject one cannot be, since a subject is whatever UUID the client
// sends (config.apple.sandboxDailyBudgetGbp). One key per day, expiring after
// two so a day's total is never read past its own day and never accumulates.
const DAY_MS = 24 * 60 * 60 * 1000;

export function sandboxDailyKey(now = Date.now()) {
  return `sandboxDaily:${new Date(now).toISOString().slice(0, 10)}`;
}

export function getSandboxDailyMicros(backing = store, now = Date.now()) {
  return Number(backing.get(sandboxDailyKey(now)) || 0);
}

export function addSandboxDailyMicros(micros, backing = store, now = Date.now()) {
  const next = getSandboxDailyMicros(backing, now) + micros;
  backing.set(sandboxDailyKey(now), next, 2 * DAY_MS);
  return next;
}

// ---- Purchase idempotency & refund tracking --------------------------------
//
// Keyed by the store transaction/order id alone, never combined with subject:
// the same account legitimately tops up repeatedly, but each individual
// purchase must be creditable exactly once. Check-then-set with no await in
// between (both are synchronous Map ops) so nothing can interleave.

export function creditKey(platform, creditId) {
  return `credited:${platform}:${creditId}`;
}

export function alreadyCredited(platform, creditId, backing = store) {
  return Boolean(backing.get(creditKey(platform, creditId)));
}

export function markCredited(platform, creditId, dataOrBacking = true, backing = store) {
  let data = dataOrBacking;
  let storeToUse = backing;
  if (dataOrBacking && typeof dataOrBacking === 'object' && typeof dataOrBacking.get === 'function' && typeof dataOrBacking.set === 'function') {
    data = true;
    storeToUse = dataOrBacking;
  }
  storeToUse.set(creditKey(platform, creditId), data, null);
}

export function getCreditRecord(platform, creditId, backing = store) {
  const val = backing.get(creditKey(platform, creditId));
  if (!val) return null;
  if (val === true) return { credited: true };
  return val;
}

export function refundTopUp(platform, creditId, options = {}, backing = store) {
  // One unit: the clawback, the refunded markers and the revocation land
  // together or not at all — a half-applied refund would either keep the
  // credit or, retried, deduct it twice.
  return inBatch(backing, () => applyRefund(platform, creditId, options, backing));
}

function applyRefund(platform, creditId, { subject = null, productId = null, creditMicros = null }, backing) {
  const existing = getCreditRecord(platform, creditId, backing);

  // A refund for a purchase that was never credited must not write anything:
  // recording it would poison the idempotency key, so a later legitimate
  // verify would see alreadyCredited and silently grant nothing.
  if (!existing) {
    return {
      refunded: false,
      noCreditRecord: true,
      subject,
      deductedMicros: 0,
      balanceMicros: subject ? getBalanceMicros(subject, backing) : 0
    };
  }

  if (existing && typeof existing === 'object' && existing.refunded) {
    const s = existing.subject || subject;
    return {
      alreadyRefunded: true,
      subject: s,
      balanceMicros: s ? getBalanceMicros(s, backing) : 0
    };
  }

  const targetSubject = subject || (existing && typeof existing === 'object' ? existing.subject : null);
  const targetProductId = productId || (existing && typeof existing === 'object' ? existing.productId : null);

  let microsToDeduct = creditMicros;
  if (microsToDeduct === null || microsToDeduct === undefined) {
    if (existing && typeof existing === 'object' && existing.creditMicros !== undefined) {
      microsToDeduct = existing.creditMicros;
    } else if (targetProductId) {
      const topUp = findTopUp(platform, targetProductId);
      microsToDeduct = topUp ? creditMicrosForTopUp(platform, topUp.priceGbp) : 0;
    } else {
      microsToDeduct = 0;
    }
  }

  let newBalance = 0;
  if (targetSubject && microsToDeduct > 0) {
    newBalance = adjustBalance(targetSubject, -microsToDeduct, backing);
    // A refund is the one event that proves a subject's tokens were minted
    // on money that has since gone back, so every token they hold is revoked
    // with it. Honest clients notice nothing they can't recover from: the
    // next call 401s, they re-verify (or recover) and are re-issued a token
    // on the current version — against the balance as it now stands.
    bumpTokenVersion(targetSubject, backing);
  } else if (targetSubject) {
    newBalance = getBalanceMicros(targetSubject, backing);
  }

  const record = {
    ...(typeof existing === 'object' ? existing : {}),
    credited: true,
    refunded: true,
    refundedAt: Date.now(),
    subject: targetSubject,
    productId: targetProductId,
    creditMicros: microsToDeduct
  };

  markCredited(platform, creditId, record, backing);

  if (record.purchaseToken && record.purchaseToken !== creditId) {
    markCredited(platform, record.purchaseToken, record, backing);
  }
  if (record.orderId && record.orderId !== creditId) {
    markCredited(platform, record.orderId, record, backing);
  }

  return {
    refunded: true,
    subject: targetSubject,
    deductedMicros: microsToDeduct,
    balanceMicros: newBalance
  };
}

// ---- Token revocation -----------------------------------------------------
//
// A per-subject integer stamped into every issued token and checked on every
// verify. Bumping it invalidates all of a subject's outstanding tokens at
// once — constant storage, unlike a jti denylist. Absent record means
// version 0, which is also what pre-versioning tokens carry.
//
// Bumped by a refund clawback (refundTopUp above) and by the operator via
// POST /v1/admin/revoke. Never by recovery: a recovered device holding a
// token must not be able to sign every other device out of the account.

export function getTokenVersion(subject, backing = store) {
  return Number(backing.get(`tv:${subject}`) || 0);
}

export function bumpTokenVersion(subject, backing = store) {
  const next = getTokenVersion(subject, backing) + 1;
  backing.set(`tv:${subject}`, next, null);
  return next;
}

// ---- Deletion ---------------------------------------------------------------
//
// POST /v1/entitlement/delete: the user's own "delete my data". One batch, so
// a failed flush leaves everything as it was rather than half-forgotten.
//
// What goes: the balance (unused credit is forfeit — the client says so before
// it asks) and the sandbox ledger. What is scrubbed rather than removed: every
// purchase record naming the subject. Those are the idempotency keys that stop
// a store receipt being credited twice, so the key (the store's own order id)
// must stay or a replayed receipt would mint credit again; only the link to
// the subject and the raw purchase token are dropped. What is written: one
// more token version, so any token the device or a copy of it still holds is
// dead — deleting `tv:` instead would reset it to 0 and revive them.
export function forgetSubject(subject, backing = store) {
  return inBatch(backing, () => {
    const hadBalance = hasBalanceRecord(subject, backing);
    const balanceMicros = getBalanceMicros(subject, backing);
    backing.delete(balanceKey(subject));
    backing.delete(sandboxCreditKey(subject));
    forgetRecoveryLinks(subject, backing);

    let purchases = 0;
    const keys = typeof backing.keysWithPrefix === 'function' ? backing.keysWithPrefix('credited:') : [];
    for (const key of keys) {
      const rec = backing.get(key);
      if (!rec || typeof rec !== 'object' || rec.subject !== subject) continue;
      const { subject: _s, purchaseToken: _p, orderId: _o, ...kept } = rec;
      backing.set(key, { ...kept, subject: null, forgottenAt: Date.now() }, null);
      purchases += 1;
    }

    bumpTokenVersion(subject, backing);
    return { hadBalance, balanceMicros, purchases };
  });
}
