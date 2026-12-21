// Server configuration, all from the environment. Nothing here has a default
// that would weaken verification: the two "allow unverified" switches are
// opt-in, refuse to engage unless NODE_ENV is explicitly 'development', and are
// logged loudly at boot.

import crypto from 'node:crypto';
import { dirname, join } from 'node:path';

function required(name) {
  const value = process.env[name];
  if (!value) return '';
  return value;
}

function bool(name) {
  return /^(1|true|yes)$/i.test(process.env[name] || '');
}

// A PEM pasted into a dashboard arrives mangled in one of a few ways: newlines
// as literal "\n", the value still wrapped in the JSON's quotes, the whole
// service-account JSON pasted instead of its private_key field, or newlines
// flattened to spaces. Any of them makes crypto.sign throw a DECODER error on
// every verify — which is how every Android purchase and promo code failed
// with a 500 while the server looked healthy. Exported for tests.
export function normalisePem(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  if (value.startsWith('{')) {
    try {
      value = String(JSON.parse(value).private_key || '');
    } catch {
      // Not JSON after all — carry on with it as a bare key.
    }
  }
  value = value.replace(/^["']|["']$/g, '').replace(/\\n/g, '\n').trim();
  const match = value.match(/^(-----BEGIN [A-Z ]+-----)\s*([\s\S]*?)\s*(-----END [A-Z ]+-----)$/);
  if (match) {
    const body = match[2].replace(/\s+/g, '').match(/.{1,64}/g) || [];
    return `${match[1]}\n${body.join('\n')}\n${match[3]}\n`;
  }
  if (/^[A-Za-z0-9+/=\s]+$/.test(value)) {
    const body = value.replace(/\s+/g, '').match(/.{1,64}/g) || [];
    if (body.length) return `-----BEGIN PRIVATE KEY-----\n${body.join('\n')}\n-----END PRIVATE KEY-----\n`;
  }
  return value;
}

function pemParses(pem) {
  try {
    crypto.createPrivateKey(pem);
    return true;
  } catch {
    return false;
  }
}

export const config = {
  port: Number(process.env.PORT || 8787),
  env: process.env.NODE_ENV || 'production',

  // Signs the entitlement tokens clients authenticate coaching calls with.
  // Rotating it invalidates every issued token; clients re-verify silently
  // from the receipt they still hold.
  tokenSecret: required('INTENTION_TOKEN_SECRET'),
  // A token only proves "verified purchaser account" now, not "has balance"
  // (balance is always looked up live) — so unlike a subscription token,
  // nothing is lost by a long life. The only reason for any expiry at all is
  // bounding a leaked token's blast radius.
  tokenTtlMs: Number(process.env.INTENTION_TOKEN_TTL_MS || 180 * 24 * 60 * 60 * 1000),
  // Absolute cap on a token lineage: refresh used to re-stamp a fresh full
  // TTL every time, making tokens infinitely renewable and unrevocable. The
  // original issue time is carried through refresh, and once this lifetime is
  // up the client must re-verify from its stored receipt.
  tokenMaxLifetimeMs: Number(process.env.INTENTION_TOKEN_MAX_LIFETIME_MS || 365 * 24 * 60 * 60 * 1000),

  // Path to the durable state file (balances, purchase-idempotency records).
  // Point it at a mounted volume in production; unset means in-memory only,
  // which keeps tests and local dev hermetic but loses paid credit on restart.
  stateFile: process.env.INTENTION_STATE_FILE || '',

  // Where coach reports go, deliberately NOT the state file: /v1/report is
  // unauthenticated, and every write to the state file re-serialises the
  // whole ledger, so reports in it made an anonymous endpoint into ledger
  // write amplification. An append-only file beside the ledger instead,
  // size-bounded (see reports.js). Derived rather than configured — it lives
  // on whatever volume the ledger does. Unset state file means in-memory.
  reportsFile: process.env.INTENTION_STATE_FILE
    ? join(dirname(process.env.INTENTION_STATE_FILE), 'intention-reports.jsonl')
    : '',

  // Guards POST /v1/admin/revoke, the operator's way to revoke every token a
  // subject holds. Unset (or shorter than 32 characters) disables the route.
  // Generate with: openssl rand -base64 48
  adminSecret: process.env.INTENTION_ADMIN_SECRET || '',

  // How many trailing X-Forwarded-For entries were appended by proxies we
  // control or trust (Railway's edge appends the peer it actually observed).
  // The client IP is taken counting from the END of the list — the leading
  // entries are attacker-supplied. index.js logs a few raw headers after boot
  // so this assumption can be checked against real traffic.
  trustProxyHops: Number(process.env.INTENTION_TRUST_PROXY_HOPS || 1),

  // The LLM the hosted coach runs on, under our key (or via OpenAI Workload
  // Identity Federation on Cloud Run, which exchanges a GCP metadata OIDC
  // token for a short-lived OpenAI bearer token — no static key to expire).
  llm: {
    provider: process.env.INTENTION_LLM_PROVIDER || 'openai',
    apiKey: required('INTENTION_LLM_API_KEY'),
    wif: {
      identityProviderId: process.env.OPENAI_IDENTITY_PROVIDER_ID || '',
      serviceAccountId: process.env.OPENAI_SERVICE_ACCOUNT_ID || '',
      audience: process.env.OPENAI_WIF_AUDIENCE || 'https://api.openai.com',
      metadataUrl: process.env.OPENAI_WIF_METADATA_URL || 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity',
      tokenUrl: process.env.OPENAI_WIF_TOKEN_URL || 'https://auth.openai.com/oauth/token'
    },
    model: process.env.INTENTION_LLM_MODEL || 'gpt-5.6-terra',
    fastModel: process.env.INTENTION_LLM_FAST_MODEL
      || ((process.env.INTENTION_LLM_PROVIDER || 'openai') === 'anthropic' ? 'claude-haiku-4.5' : 'gpt-5.6-luna'),
    maxTokens: Number(process.env.INTENTION_LLM_MAX_TOKENS || 1024),
    fastMaxTokens: Number(process.env.INTENTION_LLM_FAST_MAX_TOKENS || 300),
    // USD per million tokens — approximate published provider pricing,
    // reviewed by hand occasionally rather than fetched live. Used to turn a
    // /v1/chat call's actual token usage into a coaching-credit deduction.
    // Cache rates mirror Anthropic's prompt-caching pricing: reads at 10% of
    // the input rate, writes at 125% — billing them at the flat input rate
    // would overcharge users for exactly the calls caching makes cheap.
    // OpenAI entries carry no cache rates: callOpenAI reports cached input as
    // plain input, so users pay the full input rate for it (see llm.js).
    pricing: {
      'gpt-5.6-terra': { inputPerMillionUsd: 2, outputPerMillionUsd: 12 },
      'gpt-5.6-luna': { inputPerMillionUsd: 0.2, outputPerMillionUsd: 1.2 },
      'gpt-5.6-sol': { inputPerMillionUsd: 4, outputPerMillionUsd: 20 },
      'gpt-6.1-sol': { inputPerMillionUsd: 2, outputPerMillionUsd: 10 },
      'claude-sonnet-5': { inputPerMillionUsd: 3, outputPerMillionUsd: 15, cacheReadPerMillionUsd: 0.3, cacheWritePerMillionUsd: 3.75 },
      'claude-haiku-4.5': { inputPerMillionUsd: 1, outputPerMillionUsd: 5, cacheReadPerMillionUsd: 0.1, cacheWritePerMillionUsd: 1.25 },
      'claude-haiku-4-5': { inputPerMillionUsd: 1, outputPerMillionUsd: 5, cacheReadPerMillionUsd: 0.1, cacheWritePerMillionUsd: 1.25 },
      default: { inputPerMillionUsd: 3, outputPerMillionUsd: 15, cacheReadPerMillionUsd: 0.3, cacheWritePerMillionUsd: 3.75 }
    },
    // Static and hand-reviewed, not a live feed — not worth the complexity
    // for a small margin buffer on a public-benefit product.
    usdToGbpRate: Number(process.env.INTENTION_USD_TO_GBP_RATE || 0.79),
    // Applied only to the cost side of a deduction, never taken off a top-up's
    // credited value: covers LLM price drift and token-estimate slack, not a
    // margin play. Keep this small.
    marginMultiplier: Number(process.env.INTENTION_MARGIN_MULTIPLIER || 1.15)
  },

  // The cut each store takes off a top-up's face price before Intention ever
  // sees the money. Apple: 15% under the App Store Small Business Program
  // (net proceeds under $1M/yr — enroll in App Store Connect), else 30%.
  // Google: 15% is the automatic rate on the first $1M/yr, 30% above it.
  // A top-up must never credit the face price 1:1 against these — that gives
  // away the store's cut as free coaching credit on every purchase.
  storeCommission: {
    apple: Number(process.env.INTENTION_APPLE_COMMISSION_RATE || 0.15),
    google: Number(process.env.INTENTION_GOOGLE_COMMISSION_RATE || 0.15)
  },
  // Intention's own margin, skimmed off what's left of a top-up after the
  // store's cut. Unlike llm.marginMultiplier (drift buffer, kept small), this
  // is a deliberate profit margin.
  topUpSkimRate: Number(process.env.INTENTION_TOPUP_SKIM_RATE || 0.20),
  // Display unit only: how many "coaching credits" a user is shown per £1 of
  // spendable balance. The ledger itself stays in microGBP-equivalent
  // internally (server/src/store.js) — this constant never changes what a
  // message actually costs, only the number printed on the paywall.
  creditsPerGbp: Number(process.env.INTENTION_CREDITS_PER_GBP || 1000),

  // The three coaching-credit top-up tiers, one consumable SKU per platform
  // per tier. `priceGbp` is the face price charged in the store — what
  // actually gets credited is computed by creditMicrosForTopUp() below, after
  // storeCommission and topUpSkimRate both come off. Override with
  // INTENTION_TOPUPS="priceGbp:appleId:googleId,...".
  topUps: parseTopUps(),

  apple: {
    bundleId: process.env.APPLE_BUNDLE_ID || 'uk.co.maybeitssoftware.intention',
    // App Store Server API credentials (App Store Connect -> Keys -> In-App
    // Purchase). Without them the server still verifies the receipt's
    // signature, but can't re-check refunds via Get Transaction Info.
    issuerId: process.env.APPLE_ISSUER_ID || '',
    keyId: process.env.APPLE_KEY_ID || '',
    privateKey: normalisePem(process.env.APPLE_PRIVATE_KEY),
    // Which App Store Server API to try FIRST. Both are always tried — a
    // transaction that isn't in one is looked up in the other (see
    // appStoreBaseUrls in apple.js) — so this is a round-trip saving for
    // dev/staging, not a gate. It no longer decides what sandbox is worth.
    environment: process.env.APPLE_ENVIRONMENT || 'production', // or 'sandbox'

    // What a sandbox purchase may ever be worth to one subject, as a face
    // price in GBP put through the same commission and skim as a real top-up.
    //
    // Sandbox purchases are free and endlessly repeatable, so this is the only
    // thing standing between a sandbox Apple Account and an unlimited supply
    // of coaching credit at our token cost. It is a lifetime total, not a
    // per-purchase limit: further sandbox purchases still verify and still
    // report success to the client, they just credit nothing once it's spent.
    //
    // One tier's worth by default — enough for App Review, and for a
    // TestFlight tester, to exercise the whole loop end to end. Set to 0 to
    // refuse sandbox credit entirely, which is the behaviour this replaced.
    sandboxCreditCapGbp: Number(process.env.INTENTION_SANDBOX_CREDIT_CAP_GBP ?? 1),

    // ...and what sandbox purchases may be worth across EVERY subject in one
    // UTC day, priced the same way. The per-subject cap above is keyed by a
    // subject the client chooses (a fresh UUID is a fresh subject, and so a
    // fresh cap), so on its own it bounds nothing: one sandbox Apple Account
    // and a loop minting UUIDs drew £1 a time without end. This is the bound
    // that does not depend on who the client says it is.
    //
    // £5 a day by default: App Review plus a handful of TestFlight testers
    // fit comfortably, and the worst case an attacker can extract is a few
    // pounds of tokens a day rather than an open tap. Once it is spent,
    // sandbox purchases still verify and report success (exactly as past the
    // per-subject cap) — they credit nothing until the next UTC day. Set to 0
    // to refuse sandbox credit altogether.
    sandboxDailyBudgetGbp: Number(process.env.INTENTION_SANDBOX_DAILY_BUDGET_GBP ?? 5)
  },

  google: {
    packageName: process.env.GOOGLE_PACKAGE_NAME || 'uk.co.maybeitssoftware.intention',
    // Play Developer API service account (static JSON key fields — local/fallback).
    clientEmail: process.env.GOOGLE_CLIENT_EMAIL || '',
    privateKey: normalisePem(process.env.GOOGLE_PRIVATE_KEY),
    // Keyless GCP Cloud Run auth: obtain a short-lived androidpublisher token
    // from the GCP metadata server (and optionally impersonate a dedicated
    // read-only billing SA via IAM Credentials API), removing GOOGLE_PRIVATE_KEY.
    useMetadataAuth: bool('GOOGLE_USE_METADATA_AUTH'),
    impersonateServiceAccount: process.env.GOOGLE_IMPERSONATE_SERVICE_ACCOUNT || '',
    metadataTokenUrl: process.env.GOOGLE_METADATA_TOKEN_URL || 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
    iamCredentialsBaseUrl: process.env.GOOGLE_IAM_CREDENTIALS_BASE_URL || 'https://iamcredentials.googleapis.com',
    // Optional secret for Google Pub/Sub webhook authorization
    webhookSecret: process.env.INTENTION_WEBHOOK_SECRET || '',
    // Play purchases carrying a purchaseType of 0 (licence-tester) or 2
    // (rewarded) moved no real money and are rejected unless a dev/staging
    // deployment explicitly opts in. Logged loudly at boot.
    //
    // Promo codes (purchaseType 1) are deliberately NOT behind this: they are
    // minted in Play Console in a fixed, exhaustible quantity and redeemable
    // once each, so they are as controlled a grant as a sale and are
    // creditable on production. That is how a tester gets real credit against
    // the real ledger without a staging deployment.
    allowTestPurchases: bool('INTENTION_ALLOW_TEST_PURCHASES')
  },

  // Development escape hatches. Both are ignored outside NODE_ENV=development.
  allowUnverifiedReceipts: bool('INTENTION_ALLOW_UNVERIFIED_RECEIPTS') && process.env.NODE_ENV === 'development'
};

// Looks up a top-up tier by the product ID a receipt/purchase reports.
export function findTopUp(platform, productId) {
  const field = platform === 'apple' ? 'appleProductId' : 'googleProductId';
  return config.topUps.find(t => t[field] === productId || t.aliases?.includes(productId)) || null;
}

// What a top-up's face price actually credits, once the store's commission
// and Intention's own skim both come off. Computed per-platform (not baked
// into the topUps table) because Apple and Google commission rates can
// differ even for the same nominal price.
export function creditMicrosForTopUp(platform, priceGbp) {
  const commissionRate = config.storeCommission[platform] ?? 0.15;
  const netProceedsGbp = priceGbp * (1 - commissionRate);
  const spendableGbp = netProceedsGbp * (1 - config.topUpSkimRate);
  return Math.round(spendableGbp * 1_000_000);
}

// The lifetime ceiling on sandbox-sourced credit for one subject, in the same
// microGBP unit the ledger keeps. Priced through creditMicrosForTopUp so that
// "one tier's worth" means exactly what a bought tier at that price is worth,
// commission and skim included, rather than a number that drifts from it.
export function sandboxCreditCapMicros(platform = 'apple') {
  const capGbp = Number(config.apple.sandboxCreditCapGbp) || 0;
  return capGbp > 0 ? creditMicrosForTopUp(platform, capGbp) : 0;
}

// The all-subjects daily ceiling on sandbox-sourced credit, same unit and
// same pricing as the per-subject cap above.
export function sandboxDailyBudgetMicros(platform = 'apple') {
  const budgetGbp = Number(config.apple.sandboxDailyBudgetGbp) || 0;
  return budgetGbp > 0 ? creditMicrosForTopUp(platform, budgetGbp) : 0;
}

// Display-only conversion from the ledger's microGBP-equivalent balance to
// the "coaching credits" figure shown in the UI.
export function microsToCredits(micros) {
  return Math.round((micros / 1_000_000) * config.creditsPerGbp);
}

function parseTopUps() {
  const DEFAULTS = [
    { priceGbp: 1, appleProductId: 'intention1pound', googleProductId: 'intention1pound', aliases: ['uk.co.maybeitssoftware.intention.coach.credit1', 'intention_coach_credit_1'] },
    { priceGbp: 2, appleProductId: 'intention2pound', googleProductId: 'intention2pound', aliases: ['uk.co.maybeitssoftware.intention.coach.credit2', 'intention_coach_credit_2'] },
    { priceGbp: 5, appleProductId: 'intention5pound', googleProductId: 'intention5pound', aliases: ['uk.co.maybeitssoftware.intention.coach.credit5', 'intention_coach_credit_5'] }
  ];
  const raw = process.env.INTENTION_TOPUPS;
  if (!raw) return DEFAULTS;
  return raw.split(',').map(entry => {
    const [priceGbp, appleProductId, googleProductId] = entry.split(':').map(s => s.trim());
    return { priceGbp: Number(priceGbp), appleProductId, googleProductId };
  });
}

export function hasOpenAiWif(llm = config.llm) {
  return llm.provider === 'openai' && Boolean(llm.wif?.identityProviderId && llm.wif?.serviceAccountId);
}

export function hasLlmCredentials(llm = config.llm) {
  return Boolean(llm.apiKey || hasOpenAiWif(llm));
}

export function hasGooglePlayKeylessAuth(google = config.google) {
  return Boolean(google.useMetadataAuth || google.impersonateServiceAccount);
}

export function hasGooglePlayCredentials(google = config.google) {
  return Boolean((google.clientEmail && google.privateKey) || hasGooglePlayKeylessAuth(google));
}

// Returns true on a healthy boot, false when required configuration is
// missing — callers exit on false, so the explicit `return true` matters (a
// bare fall-through return would read as falsy and kill a healthy boot).
export function assertBootConfig(log = console) {
  const problems = [];
  if (!config.tokenSecret) problems.push('INTENTION_TOKEN_SECRET is not set');
  if (!hasLlmCredentials()) problems.push('INTENTION_LLM_API_KEY is not set (and OpenAI Workload Identity Federation is not configured)');
  // verifyAppleReceipt refuses every receipt without these (a signature
  // alone cannot show a refund), so a production boot without them would
  // listen with every Apple purchase failing. Fail the deploy instead, which
  // keeps the previous one serving. Development keeps it a warning, so a
  // local server still starts without App Store Connect access.
  const appleMissing = [
    !config.apple.issuerId && 'APPLE_ISSUER_ID',
    !config.apple.keyId && 'APPLE_KEY_ID',
    !config.apple.privateKey && 'APPLE_PRIVATE_KEY'
  ].filter(Boolean);
  const appleKeyBroken = !appleMissing.length && !pemParses(config.apple.privateKey);
  if (config.env === 'production') {
    for (const name of appleMissing) problems.push(`${name} is not set (Apple purchases cannot be verified without it)`);
    if (appleKeyBroken) problems.push('APPLE_PRIVATE_KEY is set but is not a readable private key');
  }
  if (problems.length) {
    (log.error || log.warn)(`[intention] FATAL: Missing required environment configuration:\n  - ${problems.join('\n  - ')}\n[intention] Refusing to start — every auth/coaching call would fail.`);
    return false;
  }
  if (appleMissing.length) {
    log.warn(`[intention] App Store Server API credentials missing (${appleMissing.join(', ')}) — Apple receipts will be refused.`);
  } else if (appleKeyBroken) {
    (log.error || log.warn)('[intention] APPLE_PRIVATE_KEY is set but is not a readable private key — every Apple purchase will fail to verify.');
  }
  if (config.adminSecret && config.adminSecret.length < 32) {
    log.warn('[intention] INTENTION_ADMIN_SECRET is shorter than 32 characters, so the /v1/admin/* routes stay disabled.');
  }
  if (!hasGooglePlayCredentials()) {
    log.warn('[intention] Play Developer API credentials missing — Android purchases cannot be verified.');
  } else if (!hasGooglePlayKeylessAuth() && !pemParses(config.google.privateKey)) {
    (log.error || log.warn)('[intention] GOOGLE_PRIVATE_KEY is set but is not a readable private key — every Android purchase and promo code will fail to verify. Paste the service-account JSON\'s private_key value (or the whole JSON).');
  }
  if (config.allowUnverifiedReceipts) {
    log.warn('[intention] INTENTION_ALLOW_UNVERIFIED_RECEIPTS is on. Never use this outside local development.');
  }
  if (config.google.allowTestPurchases) {
    log.warn('[intention] INTENTION_ALLOW_TEST_PURCHASES is on — Play licence-tester and rewarded purchases will mint real credit. Never use this in production.');
  }
  // Both environments are always consulted now, so this is only a preference
  // and no longer worth warning about. What is worth saying out loud is the
  // ceiling, because it is the only bound on free credit: a sandbox Apple
  // Account costs nothing and can buy forever.
  if (config.apple.sandboxCreditCapGbp > 0 && config.apple.sandboxDailyBudgetGbp > 0) {
    log.warn(`[intention] Sandbox purchases credit up to £${config.apple.sandboxCreditCapGbp} per account and £${config.apple.sandboxDailyBudgetGbp} per day across all accounts, for App Review and TestFlight. Set INTENTION_SANDBOX_CREDIT_CAP_GBP=0 to refuse them.`);
  }
  return true;
}
