import { readFileSync } from 'node:fs';
import { config, microsToCredits, findTopUp, hasLlmCredentials, hasGooglePlayCredentials } from './config.js';

// GET /v1/admin/stats: aggregate counts for the operator dashboard, which
// polls every app's backend with one generic envelope. Counts only — no
// subject, transaction id, token or anything else that identifies a device
// ever leaves this module.
//
// Two sources:
//   - The durable store, for what it actually holds: balance records,
//     purchase-idempotency records (with creditedAt / refundedAt) and token
//     versions. It is an in-process Map (FileStore only mirrors it to disk),
//     so a pass over it is a memory walk with no I/O — cheaper than any single
//     ledger write, which re-serialises the whole Map. Still memoised for
//     SNAPSHOT_TTL_MS so a polling dashboard costs at most one walk a minute.
//   - In-memory chat counters (ChatUsage below), because the ledger records
//     balances, not calls. Per instance, lost on restart — the response says so.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SNAPSHOT_TTL_MS = 60_000;

// Below this many calls an error rate is noise, not a signal.
const UPSTREAM_ALERT_MIN_CALLS = 5;
const UPSTREAM_ALERT_RATE = 0.2;

// ---- Chat counters ---------------------------------------------------------

// Hourly buckets over a rolling 24h. Distinct subjects are held only to count
// them (they are already non-reversible hashes) and are dropped with their
// bucket; they are never returned.
export class ChatUsage {
  constructor() {
    this.buckets = new Map();
    this.since = Date.now();
  }

  bucket(now) {
    const hour = Math.floor(now / HOUR_MS);
    let b = this.buckets.get(hour);
    if (!b) {
      b = { requests: 0, upstreamErrors: 0, inputTokens: 0, outputTokens: 0, subjects: new Set() };
      this.buckets.set(hour, b);
      for (const key of this.buckets.keys()) {
        if (key <= hour - 24) this.buckets.delete(key);
      }
    }
    return b;
  }

  recordCall(subject, usage = {}, now = Date.now()) {
    const b = this.bucket(now);
    b.requests += 1;
    b.inputTokens += (usage.inputTokens || 0) + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0);
    b.outputTokens += usage.outputTokens || 0;
    if (subject) b.subjects.add(subject);
  }

  recordUpstreamError(now = Date.now()) {
    this.bucket(now).upstreamErrors += 1;
  }

  last24h(now = Date.now()) {
    const floor = Math.floor(now / HOUR_MS) - 23;
    const out = { requests: 0, upstreamErrors: 0, inputTokens: 0, outputTokens: 0, activeAccounts: 0 };
    const subjects = new Set();
    for (const [hour, b] of this.buckets) {
      if (hour < floor) continue;
      out.requests += b.requests;
      out.upstreamErrors += b.upstreamErrors;
      out.inputTokens += b.inputTokens;
      out.outputTokens += b.outputTokens;
      for (const s of b.subjects) subjects.add(s);
    }
    out.activeAccounts = subjects.size;
    return out;
  }
}

export const chatUsage = new ChatUsage();

// ---- Store aggregates ------------------------------------------------------

const snapshots = new WeakMap();

function emptyAggregate() {
  return {
    accounts: 0,
    accountsWithCredit: 0,
    balanceMicros: 0,
    revokedSubjects: 0,
    purchases: {
      apple: { d1: 0, d30: 0, all: 0 },
      google: { d1: 0, d30: 0, all: 0 }
    },
    sandboxPurchases30d: 0,
    refunds30d: 0,
    creditedMicros30d: 0,
    promos: { d30: 0, all: 0, micros30d: 0, microsAll: 0 },
    // Money on paid, unrefunded sales, in GBP. `sales` is the tier's ex-VAT
    // price (the store adds VAT on top: a £1 tier sells for £1.19 in the UK),
    // `fees` the store's commission on it, `credit` what the buyer got.
    money: {
      d30: { sales: 0, fees: 0, credit: 0 },
      all: { sales: 0, fees: 0, credit: 0 }
    },
    // Monthly buckets of paid, unrefunded sales keyed by UTC "YYYY-MM".
    moneyByMonth: new Map()
  };
}

function addSale(bucket, platform, rec) {
  const tier = findTopUp(platform, rec.productId);
  if (!tier) return;
  const rate = config.storeCommission[platform] ?? 0.15;
  bucket.sales += tier.priceGbp;
  bucket.fees += tier.priceGbp * rate;
  bucket.credit += (Number(rec.creditMicros) || 0) / 1_000_000;
}

function utcMonthKey(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function addMonthlySale(byMonth, platform, rec, at) {
  const month = utcMonthKey(at);
  if (!month || !findTopUp(platform, rec.productId)) return;
  let bucket = byMonth.get(month);
  if (!bucket) {
    bucket = { sales: 0, fees: 0, credit: 0 };
    byMonth.set(month, bucket);
  }
  addSale(bucket, platform, rec);
}

function monthlyPayoutPoints(byMonth, now) {
  if (!byMonth || byMonth.size === 0) return [];
  const months = [...byMonth.keys()].sort();
  const [firstY, firstM] = months[0].split('-').map(Number);
  const lastSale = months[months.length - 1];
  const current = utcMonthKey(now);
  const endKey = current && current > lastSale ? current : lastSale;
  const [endY, endM] = endKey.split('-').map(Number);

  const points = [];
  let y = firstY;
  let m = firstM;
  while (y < endY || (y === endY && m <= endM)) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const bucket = byMonth.get(key);
    points.push({ month: key, value: bucket ? round2(bucket.sales - bucket.fees) : 0 });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return points;
}

// Whether a credit record came from a redeemed promo code rather than a sale.
// Records written since the flag was added carry `promo: true`. Older Google
// ones are still recognisable: every Play sale has a "GPA." order id, and a
// promo-code redemption has none, so its credit id fell back to the purchase
// token. Older Apple promo records left no trace and count as sales.
export function isPromoRecord(platform, rec) {
  if (typeof rec.promo === 'boolean') return rec.promo;
  if (platform !== 'google') return false;
  const id = String(rec.creditId || '');
  return id !== '' && !id.startsWith('GPA.');
}

// One pass over the live entries. Returns null for a backing that cannot be
// walked (a test double with only get/set).
function aggregate(backing, now) {
  if (typeof backing?.keysWithPrefix !== 'function' && !(backing?.map instanceof Map)) return null;
  const agg = emptyAggregate();
  // A Google purchase is recorded under its order id and its purchase token;
  // dedupe on the record's own creditId so it counts once.
  const seen = new Set();

  for (const [key, value] of liveEntries(backing, now)) {
    if (key.startsWith('balance:')) {
      const micros = Number(value) || 0;
      agg.accounts += 1;
      if (micros > 0) {
        agg.accountsWithCredit += 1;
        agg.balanceMicros += micros;
      }
    } else if (key.startsWith('tv:')) {
      if (Number(value) > 0) agg.revokedSubjects += 1;
    } else if (key.startsWith('credited:')) {
      const platform = key.slice('credited:'.length, key.indexOf(':', 'credited:'.length));
      const counts = agg.purchases[platform];
      if (!counts) continue;
      const rec = value && typeof value === 'object' ? value : {};
      const id = `${platform}:${rec.creditId || key}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const at = Number(rec.creditedAt) || 0;
      const recent30 = at && now - at <= 30 * DAY_MS;
      if (rec.refundedAt && now - rec.refundedAt <= 30 * DAY_MS) agg.refunds30d += 1;
      if (rec.environment === 'sandbox') {
        if (recent30) agg.sandboxPurchases30d += 1;
        continue;
      }
      if (isPromoRecord(platform, rec)) {
        const micros = Number(rec.creditMicros) || 0;
        agg.promos.all += 1;
        agg.promos.microsAll += micros;
        if (recent30) {
          agg.promos.d30 += 1;
          agg.promos.micros30d += micros;
        }
        continue;
      }
      counts.all += 1;
      if (!rec.refundedAt && !rec.refunded) {
        addSale(agg.money.all, platform, rec);
        if (recent30) addSale(agg.money.d30, platform, rec);
        if (at > 0) addMonthlySale(agg.moneyByMonth, platform, rec, at);
      }
      if (recent30) {
        counts.d30 += 1;
        agg.creditedMicros30d += Number(rec.creditMicros) || 0;
      }
      if (at && now - at <= DAY_MS) counts.d1 += 1;
    }
  }
  return agg;
}

function* liveEntries(backing, now) {
  if (backing.map instanceof Map) {
    for (const [key, entry] of backing.map) {
      if (entry.expiresAt && entry.expiresAt < now) continue;
      yield [key, entry.value];
    }
    return;
  }
  for (const prefix of ['balance:', 'tv:', 'credited:']) {
    for (const key of backing.keysWithPrefix(prefix, now)) yield [key, backing.get(key)];
  }
}

function cachedAggregate(backing, now) {
  const hit = snapshots.get(backing);
  if (hit && now - hit.at < SNAPSHOT_TTL_MS) return hit.agg;
  const agg = aggregate(backing, now);
  if (agg) snapshots.set(backing, { at: now, agg });
  return agg;
}

// ---- Envelope --------------------------------------------------------------

let packageVersion = null;
function serverVersion() {
  // Cloud Run names every deploy; that is the more useful answer when present.
  if (process.env.K_REVISION) return process.env.K_REVISION;
  if (packageVersion === null) {
    try {
      packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || 'unknown';
    } catch (e) {
      packageVersion = 'unknown';
    }
  }
  return packageVersion;
}

const metric = (key, label, value, unit = null, window = null) => ({ key, label, value, unit, window });
const round2 = (n) => Math.round(n * 100) / 100;

// Where the money from paid sales goes, in the order it flows: the ex-VAT
// sale, the store's cut, the payout that reaches the developer, the credit
// handed to buyers, what that credit costs at OpenAI once used (usage is
// charged at cost × marginMultiplier, so credit buys cost / multiplier), and
// what is left once it all is.
function moneyMetrics(m, window) {
  const suffix = window === 'all time' ? '_total' : `_${window}`;
  const payout = m.sales - m.fees;
  const llmCost = m.credit / config.llm.marginMultiplier;
  return [
    metric(`sales_ex_vat_gbp${suffix}`, 'Sales (ex VAT)', round2(m.sales), 'GBP', window),
    metric(`store_fees_gbp${suffix}`, 'Store fees', round2(m.fees), 'GBP', window),
    metric(`payout_gbp${suffix}`, 'Your payout', round2(payout), 'GBP', window),
    metric(`credit_issued_gbp${suffix}`, 'Credit given to buyers', round2(m.credit), 'GBP', window),
    metric(`llm_cost_if_used_gbp${suffix}`, 'OpenAI cost if all used', round2(llmCost), 'GBP', window),
    metric(`margin_gbp${suffix}`, 'Your margin (if all used)', round2(payout - llmCost), 'GBP', window)
  ];
}

export function configAlerts() {
  const alerts = [];
  const production = config.env === 'production';
  if (!hasLlmCredentials()) {
    alerts.push({ level: 'danger', message: 'INTENTION_LLM_API_KEY is not set (and OpenAI Workload Identity Federation is not configured): every coaching call will fail.' });
  }
  if (!config.stateFile && production) {
    alerts.push({ level: 'danger', message: 'INTENTION_STATE_FILE is not set: balances live in memory and a restart wipes paid credit.' });
  }
  if (!config.apple.issuerId || !config.apple.keyId || !config.apple.privateKey) {
    alerts.push({ level: 'warning', message: 'App Store Server API credentials are missing: Apple purchases cannot be verified.' });
  }
  if (!hasGooglePlayCredentials()) {
    alerts.push({ level: 'warning', message: 'Play Developer API credentials are missing: Android purchases cannot be verified.' });
  }
  if (!config.google.webhookSecret) {
    alerts.push({ level: 'warning', message: 'INTENTION_WEBHOOK_SECRET is not set: Google refund notifications are not accepted.' });
  }
  if (config.allowUnverifiedReceipts && production) {
    alerts.push({ level: 'danger', message: 'INTENTION_ALLOW_UNVERIFIED_RECEIPTS is on in production.' });
  }
  if (config.google.allowTestPurchases && production) {
    alerts.push({ level: 'warning', message: 'INTENTION_ALLOW_TEST_PURCHASES is on: Play test purchases mint real credit.' });
  }
  return alerts;
}

// storeHealthy: the result of the same probe /health runs.
export function buildStats({ backing, usage = chatUsage, storeHealthy, now = Date.now() }) {
  const alerts = configAlerts();
  let agg = null;
  if (storeHealthy) {
    try {
      agg = cachedAggregate(backing, now);
    } catch (e) {
      agg = null;
    }
  }
  if (!storeHealthy) alerts.unshift({ level: 'danger', message: 'State store probe failed: purchases and chat deductions cannot be saved.' });

  const chat = usage.last24h(now);
  if (chat.requests + chat.upstreamErrors >= UPSTREAM_ALERT_MIN_CALLS &&
      chat.upstreamErrors / (chat.requests + chat.upstreamErrors) >= UPSTREAM_ALERT_RATE) {
    alerts.push({ level: 'warning', message: `${chat.upstreamErrors} of ${chat.requests + chat.upstreamErrors} LLM calls failed upstream in the last 24h.` });
  }
  alerts.push({
    level: 'info',
    message: `Chat counters are per instance and cover ${Math.min(24, Math.floor((now - usage.since) / HOUR_MS))}h since this instance started.`
  });

  const metrics = [];
  if (agg) {
    metrics.push(
      metric('accounts_total', 'Accounts', agg.accounts),
      metric('accounts_with_credit', 'Accounts with credit', agg.accountsWithCredit),
      metric('credit_balance_total', 'Outstanding credit', microsToCredits(agg.balanceMicros), 'credits'),
      metric('credit_liability_gbp', 'Outstanding credit value', round2(agg.balanceMicros / 1_000_000), 'GBP'),
      metric('purchases_apple_24h', 'Apple purchases', agg.purchases.apple.d1, null, '24h'),
      metric('purchases_google_24h', 'Google purchases', agg.purchases.google.d1, null, '24h'),
      metric('purchases_apple_30d', 'Apple purchases', agg.purchases.apple.d30, null, '30d'),
      metric('purchases_google_30d', 'Google purchases', agg.purchases.google.d30, null, '30d'),
      metric('purchases_total', 'Paid purchases', agg.purchases.apple.all + agg.purchases.google.all),
      ...moneyMetrics(agg.money.d30, '30d'),
      ...moneyMetrics(agg.money.all, 'all time'),
      metric('openai_exposure_gbp', 'OpenAI cost if all outstanding credit is used',
        round2(agg.balanceMicros / 1_000_000 / config.llm.marginMultiplier), 'GBP'),
      metric('promo_redemptions_30d', 'Promo codes redeemed', agg.promos.d30, null, '30d'),
      metric('promo_credit_gbp_30d', 'Promo credit given', round2(agg.promos.micros30d / 1_000_000), 'GBP', '30d'),
      metric('promo_redemptions_total', 'Promo codes redeemed', agg.promos.all, null, 'all time'),
      metric('promo_credit_gbp_total', 'Promo credit given', round2(agg.promos.microsAll / 1_000_000), 'GBP', 'all time'),
      metric('sandbox_purchases_30d', 'Sandbox purchases', agg.sandboxPurchases30d, null, '30d'),
      metric('refunds_30d', 'Refunds', agg.refunds30d, null, '30d'),
      metric('revoked_accounts_total', 'Accounts with revoked tokens', agg.revokedSubjects)
    );
  }
  metrics.push(
    metric('chat_requests_24h', 'Coach requests', chat.requests, null, '24h'),
    metric('chat_active_accounts_24h', 'Active coach accounts', chat.activeAccounts, null, '24h'),
    metric('chat_input_tokens_24h', 'LLM input tokens', chat.inputTokens, 'tokens', '24h'),
    metric('chat_output_tokens_24h', 'LLM output tokens', chat.outputTokens, 'tokens', '24h'),
    metric('chat_upstream_errors_24h', 'LLM upstream errors', chat.upstreamErrors, null, '24h')
  );

  const series = [];
  if (agg) {
    series.push({
      key: 'payout_gbp_by_month',
      label: 'Income after store fees',
      unit: 'GBP',
      points: monthlyPayoutPoints(agg.moneyByMonth, now)
    });
  }

  const status = !storeHealthy ? 'down'
    : alerts.some(a => a.level === 'danger' || a.level === 'warning') ? 'degraded'
    : 'ok';

  return {
    app: 'intention',
    version: serverVersion(),
    generatedAt: new Date(now).toISOString(),
    status,
    metrics,
    series,
    alerts
  };
}
