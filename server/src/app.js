import {
  config, findTopUp, creditMicrosForTopUp, hasGooglePlayCredentials, microsToCredits, sandboxCreditCapMicros, sandboxDailyBudgetMicros
} from './config.js';
import { verifyAppleReceipt, verifyAppleJWS, decodeJWS, VerificationError } from './apple.js';
import { verifyGooglePurchase, consumePurchase } from './google.js';
import { signToken, verifyToken, subjectFor, safeEqualString, TokenError } from './tokens.js';
import {
  adjustBalance, getBalanceMicros, markCredited,
  getCreditRecord, refundTopUp, hasBalanceRecord,
  getTokenVersion, bumpTokenVersion, getSandboxCreditMicros, addSandboxCreditMicros,
  getSandboxDailyMicros, addSandboxDailyMicros, inBatch, forgetSubject,
  linkRecovery, recoverySubjects, StoreError, store
} from './store.js';
import { reports as defaultReports } from './reports.js';
import { callCoachLLM, UpstreamError } from './llm.js';
import { reservations } from './reservations.js';
import { rateLimiter } from './ratelimit.js';
import { logEvent, newRequestId } from './log.js';
import { buildStats, chatUsage } from './stats.js';

// Request handling, kept transport-agnostic: `handleRequest` takes a plain
// { method, path, headers, body, ip, query } and returns { status, body }.
// index.js wraps it in a node:http server; tests call it directly.

const MAX_MESSAGES = 60;
const MAX_CONTENT_CHARS = 8000;
// The system prompt is built client-side and includes user-editable
// coachInstructions, so this is sized from measurement, not guessed: the
// largest realistic buildGateSystemPrompt output (every context field full,
// default instructions) is ~12.5k chars, so 32k leaves room for elaborate
// custom instructions while still bounding the field.
const MAX_SYSTEM_CHARS = 32_000;
// The block-array form of `system` exists purely for prompt-cache
// breakpoints, and Anthropic honours at most 4 cache_control markers per
// request — more blocks than that could never buy anything.
const MAX_SYSTEM_BLOCKS = 4;
// Per-field caps multiply: 60 messages x 8k chars is 480k chars ≈ 120k input
// tokens on a single call, purchasable with one micro of credit. The
// aggregate cap is the real cost bound; it comfortably fits the client's
// 40-message transcript window plus prompt and tools.
const MAX_TOTAL_INPUT_CHARS = 120_000;
const MAX_TOOLS = 8;
const TOOL_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const MAX_TOOL_DESCRIPTION_CHARS = 2_000;
const MAX_TOOL_SCHEMA_CHARS = 4_000;
const MAX_TOOL_SCHEMA_DEPTH = 8;
// Not about credit — that's the reservation below. This stops one token pinning
// a pile of simultaneous upstream calls and burning the provider rate limit.
const MAX_INFLIGHT_PER_SUBJECT = 2;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// Per-IP limits on everything reachable without a token, checked before the
// route switch so expensive work (receipt verification, JWS parsing) never
// starts for a flood. Sized well above legitimate client behaviour — verify
// fires on app launch.
const IP_LIMITS = {
  '/v1/entitlement/verify': { limit: 30, windowMs: 10 * MINUTE },
  '/v1/entitlement/refresh': { limit: 60, windowMs: 10 * MINUTE },
  // Unauthenticated by necessity — the whole point is that the caller has
  // nothing left but the account UUID — so this and the miss lockout below
  // are the only things standing in front of it.
  '/v1/entitlement/recover': { limit: 30, windowMs: HOUR },
  // The in-app "Delete my coaching data". Same credential as recover (the
  // account UUID), so the same budget, and misses share recover's lockout.
  '/v1/entitlement/delete': { limit: 10, windowMs: HOUR },
  '/v1/webhooks/apple': { limit: 120, windowMs: MINUTE },
  '/v1/webhooks/google': { limit: 120, windowMs: MINUTE },
  // Reporting is deliberately reachable without a token (a user on their own
  // API key has none, and Play requires them to be able to report too), so the
  // IP limit is the only thing standing in front of it. Low, because reporting
  // is a rare human act — but not so low that a genuinely bad session can't be
  // reported several times over.
  '/v1/report': { limit: 20, windowMs: HOUR },
  // Operator-only, so legitimate use is a handful of calls a day; the limit is
  // what makes guessing the admin secret pointless on top of its length.
  '/v1/admin/revoke': { limit: 10, windowMs: HOUR },
  '/v1/admin/move-balance': { limit: 10, windowMs: HOUR },
  // Read-only and polled by the operator dashboard (every 30s is 120/hour),
  // so it gets more room than the mutating admin routes. Still per IP and
  // still in front of the secret check.
  '/v1/admin/stats': { limit: 120, windowMs: HOUR }
};

// Failed recoveries are tracked separately from volume: a miss
// means someone is guessing account UUIDs. Ten an hour per IP is what keeps a
// 122-bit v4 UUID unguessable in practice rather than only in theory.
//
// The endpoint answers in three shapes, and only one of them is an oracle
// worth anything: 400 `bad_request` for a token that is not even the right
// shape (or a platform that does not exist), 404 `no_balance_for_account` for
// a well-formed id nobody has purchased under, and 200 for one that has. So a
// guesser learns "that was not a UUID" for free — which they already knew,
// having typed it — and every guess that *is* a plausible UUID gets the one
// undifferentiated 404, charged against the budget below.
const RECOVER_FAILS = { limit: 10, windowMs: HOUR };

// Per-subject limits, checked inside the endpoints once the token is known.
const CHAT_LIMIT = { limit: 30, windowMs: MINUTE };

export async function handleRequest({ method, path, headers = {}, body = null, query = {}, ip = '' }, deps = {}) {
  const backing = deps.store || store;
  const limiter = deps.rateLimiter || rateLimiter;

  if (method === 'GET' && path === '/health') {
    return healthEndpoint(backing, limiter, ip);
  }
  if (method === 'GET' && path === '/health/ai') {
    return aiHealthEndpoint(deps, limiter, ip);
  }
  if (method === 'GET' && path === '/v1/admin/stats') {
    const statsLimit = IP_LIMITS[path];
    if (!limiter.check(`ip:${path}`, ip || 'unknown', statsLimit.limit, statsLimit.windowMs)) {
      return rateLimited();
    }
    return adminStatsEndpoint(headers, backing, deps.chatUsage || chatUsage);
  }
  if (method !== 'POST') {
    return json(405, { error: 'Method not allowed', code: 'method_not_allowed' });
  }

  const ipLimit = IP_LIMITS[path];
  if (ipLimit && !limiter.check(`ip:${path}`, ip || 'unknown', ipLimit.limit, ipLimit.windowMs)) {
    return rateLimited();
  }

  try {
    switch (path) {
      case '/v1/entitlement/verify': return await verifyEndpoint(body, headers, deps, backing);
      case '/v1/entitlement/refresh': return refreshEndpoint(body, backing);
      case '/v1/entitlement/recover': return recoverEndpoint(body, backing, limiter, ip);
      case '/v1/entitlement/delete': return deleteEndpoint(body, backing, limiter, ip, deps.reports || defaultReports);
      case '/v1/chat': return await chatEndpoint(headers, body, deps, backing, limiter);
      case '/v1/classify': return await chatEndpoint(headers, { ...(body && typeof body === 'object' ? body : {}), tier: 'fast' }, deps, backing, limiter);
      case '/v1/report': return reportEndpoint(headers, body, deps.reports || defaultReports);
      case '/v1/admin/revoke': return adminRevokeEndpoint(headers, body, backing);
      case '/v1/admin/move-balance': return adminMoveBalanceEndpoint(headers, body, backing);
      case '/v1/webhooks/apple': return await appleWebhookEndpoint(body, deps, backing);
      case '/v1/webhooks/google': return await googleWebhookEndpoint(body, headers, deps, backing, query);
      default:
        return json(404, { error: 'Not found', code: 'not_found' });
    }
  } catch (e) {
    if (e instanceof TokenError || e instanceof VerificationError) {
      // server_misconfigured is a store-signed purchase this deployment's
      // product or bundle config doesn't recognise — our gap, not the
      // buyer's. 503 keeps it retryable: the native clients finish a
      // transaction on a definitive 4xx, which would drop a paid purchase.
      const status = e.code === 'upstream_unavailable' || e.code === 'server_misconfigured' ? 503
        : e.code === 'entitlement_expired' ? 402
        : 401;
      return json(status, { error: e.message, code: e.code });
    }
    if (e instanceof UpstreamError) {
      return json(e.status, { error: e.message, code: 'upstream_error' });
    }
    // The state file could not be written. FileStore has already rolled the
    // change back, so nothing was acknowledged that is not on disk — a credit
    // that 503s here was not credited, and the client's retry will credit it.
    if (e instanceof StoreError) {
      console.error('[intention] state write failed', e.cause || e);
      return json(503, { error: 'Temporarily unable to save. Try again shortly.', code: 'store_unavailable' });
    }
    console.error('[intention] unhandled error', e);
    return json(500, { error: 'Internal error', code: 'internal_error' });
  }
}

// ---- Health ---------------------------------------------------------------

// How often the probe is allowed to actually write. A FileStore mutation
// serialises the whole ledger and fsyncs it, so the write must not be on a
// path anyone can call at will: /health is unauthenticated and, unlike every
// other route, is answered before the IP limits below — so an unthrottled
// probe is disk write amplification that grows with every purchase ever made.
//
// Reads still happen on every request, which is what catches the failure this
// exists for on all but the first call after a volume goes: a store whose
// backing file vanished cannot answer the value it just wrote either.
const HEALTH_WRITE_INTERVAL_MS = 30_000;
const HEALTH_PROBE_KEY = 'health:probe';

// A ceiling on probe traffic regardless. Railway only calls this at deploy
// time; anything above this rate is not a deploy.
const HEALTH_LIMIT = { limit: 120, windowMs: MINUTE };

function healthEndpoint(backing, limiter, ip) {
  if (!limiter.check('ip:/health', ip || 'unknown', HEALTH_LIMIT.limit, HEALTH_LIMIT.windowMs)) {
    return rateLimited();
  }
  return probeStore(backing)
    ? json(200, { ok: true })
    : json(503, { ok: false, code: 'store_unavailable' });
}

// Readiness, not liveness: a store round-trip, including a real write, so a
// FileStore whose volume unmounted after boot fails here rather than at the
// next purchase. Boot-time config problems already stop the process. Shared
// by /health and /v1/admin/stats, so both throttle the write the same way.
function probeStore(backing) {
  try {
    const previous = Number(backing.get(HEALTH_PROBE_KEY) || 0);
    const now = Date.now();
    if (now - previous >= HEALTH_WRITE_INTERVAL_MS) {
      backing.set(HEALTH_PROBE_KEY, now, 10 * MINUTE);
      if (!(Number(backing.get(HEALTH_PROBE_KEY)) > 0)) throw new Error('probe read back empty');
    } else if (!(previous > 0)) {
      throw new Error('probe read back empty');
    }
    return true;
  } catch (e) {
    console.error('[intention] health probe failed', e);
    return false;
  }
}

// Deep AI readiness probe: a real, tiny tool-less call through the same
// callCoachLLM path /v1/chat uses (configured provider, model and credentials).
// Unauthenticated, so it is rate-limited by IP like /health, coalesced across
// concurrent callers, and cached (5m on success, 1m on failure). The 6s cap
// sits inside the caller's 8s timeout so a hung upstream returns a clean 503.
const AI_HEALTH_OK_TTL_MS = 5 * MINUTE;
const AI_HEALTH_FAIL_TTL_MS = MINUTE;
const AI_HEALTH_TIMEOUT_MS = 6_000;
const AI_HEALTH_MAX_TOKENS = 16;

let aiHealthCache = null; // { ok: boolean, expiresAt: number }
let aiHealthInFlight = null; // Promise<boolean>

export function resetAiHealthCache() {
  aiHealthCache = null;
  aiHealthInFlight = null;
}

function aiHealthResponse(ok) {
  return ok
    ? json(200, { ok: true })
    : json(503, { ok: false, code: 'llm_unavailable' });
}

function raceWithTimeout(promise, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`AI health probe timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

async function probeAi(llm) {
  try {
    await raceWithTimeout(
      llm(
        { system: [], messages: [{ role: 'user', content: 'Reply with ok.' }], tools: [] },
        { maxTokens: AI_HEALTH_MAX_TOKENS, timeoutMs: AI_HEALTH_TIMEOUT_MS }
      ),
      AI_HEALTH_TIMEOUT_MS
    );
    return true;
  } catch (e) {
    console.error('[intention] AI health probe failed', e);
    return false;
  }
}

async function aiHealthEndpoint(deps, limiter, ip) {
  if (!limiter.check('ip:/health/ai', ip || 'unknown', HEALTH_LIMIT.limit, HEALTH_LIMIT.windowMs)) {
    return rateLimited();
  }
  const now = deps.now || (() => Date.now());
  if (aiHealthCache && now() < aiHealthCache.expiresAt) {
    return aiHealthResponse(aiHealthCache.ok);
  }
  if (!aiHealthInFlight) {
    const llm = deps.callCoachLLM || callCoachLLM;
    const probe = (async () => {
      try {
        const ok = await probeAi(llm);
        if (aiHealthInFlight === probe) {
          aiHealthCache = {
            ok,
            expiresAt: now() + (ok ? AI_HEALTH_OK_TTL_MS : AI_HEALTH_FAIL_TTL_MS)
          };
        }
        return ok;
      } finally {
        if (aiHealthInFlight === probe) aiHealthInFlight = null;
      }
    })();
    aiHealthInFlight = probe;
  }
  return aiHealthResponse(await aiHealthInFlight);
}

// ---- Entitlement ----------------------------------------------------------

async function verifyEndpoint(body, headers, deps, backing) {
  const platform = body?.platform;
  const receipt = body?.receipt;
  if (!platform || !receipt) {
    return json(400, { error: 'platform and receipt are required', code: 'bad_request' });
  }

  let result;
  if (platform === 'apple') {
    result = await (deps.verifyApple || verifyAppleReceipt)(receipt);
  } else if (platform === 'google') {
    result = await (deps.verifyGoogle || verifyGooglePurchase)(receipt);
  } else {
    return json(400, { error: `Unknown platform: ${platform}`, code: 'bad_request' });
  }

  // A promo code is redeemed in the App Store / Play Store, outside this app's
  // own purchase flow, so its transaction carries no account token to key a
  // balance by. For those — and only those — the client asserts the same
  // device-local UUID its real purchases are already keyed by, so a tester's
  // promo credit lands in the very same balance as anything they later buy.
  //
  // Strictly a fallback: whenever the store gave us a token that one wins, so
  // a tampered client can never re-point a real sale at a subject of its
  // choosing. The residual risk is narrow and deliberate — someone who already
  // knew another person's account UUID could direct a promo grant at their
  // balance, which adds credit rather than taking it.
  const storeToken = platform === 'apple' ? result.appAccountToken : result.obfuscatedExternalAccountId;
  const accountToken = storeToken || (result.isPromo ? assertedAccountToken(body?.accountToken) : '');
  if (!accountToken) {
    return json(400, {
      error: 'A redeemed code needs an account token to credit.',
      code: 'account_token_required'
    });
  }
  // ...with one relaxation, added for recovery. A device that recovered by
  // code holds a live token for subject A while its own freshly-minted local
  // UUID attests as B, so without this its next top-up credits B and the
  // credit it just paid for appears to vanish. So: a valid, current, unrevoked
  // bearer token for the *same platform* names the subject instead.
  //
  // What that trades away is "the store's word beats the client's, always".
  // What it does not trade away is anything that could take credit off
  // somebody: the override is additive-only, it can only ever name a subject
  // the caller already holds a live signed token for (which is exactly the
  // credential they would use to spend that balance anyway), and the
  // `credited:` record below is written against the overridden subject, so a
  // later refund claws back from the balance the money actually landed in.
  const attested = bearerSubjectFor(headers, platform, backing) || subjectFor(platform, accountToken);
  // ...and creditTopUp, not this line, has the last word on which subject the
  // response is for. The override above only works while the client is still
  // holding a live bearer, and the path it exists for is precisely the one
  // where it is not: tokens age out at tokenMaxLifetimeMs, refreshEntitlement
  // then falls back to re-verifying the stored receipt, and that fallback
  // sends no Authorization header. Every recovered user would eventually land
  // back on their device-attested subject, see a zero balance, and strand the
  // credit they paid for.
  //
  // So the *credit record* is the authority, exactly as it is for the refund
  // clawback below: for a transaction that was already credited, the response
  // names the subject the money actually went to. That needs no bearer and no
  // client change, and it cannot be turned into a way of reading a stranger's
  // balance that a receipt is not already — an ordinary receipt carries the
  // buyer's own appAccountToken, so possessing it already resolves to their
  // subject on the line above.
  const subject = await creditTopUp(platform, attested, result, backing, deps);
  return json(200, {
    ...entitlementResponse(subject, platform, result.productId, backing, { src: 'store' }),
    ...recoveryLink(body, platform, subject, backing)
  });
}

// A bearer on /v1/entitlement/verify is optional and advisory, so every way of
// being invalid — forged, expired, revoked, for the other store — silently
// yields nothing and lets the store-attested subject stand. Throwing here
// would turn a stale token on a device that is otherwise mid-purchase into a
// 401 on a purchase the store already took the money for.
function bearerSubjectFor(headers, platform, backing) {
  const raw = bearer(headers);
  if (!raw) return '';
  try {
    const claims = assertTokenCurrent(verifyToken(raw, config.tokenSecret), backing);
    return claims.platform === platform ? claims.sub : '';
  } catch (e) {
    return '';
  }
}

// Both clients key a balance by a UUID they generate once and keep (Keychain
// on Apple, SharedPreferences on Android). Shape-checked and bounded rather
// than taken as-is, so the subject hash can never be fed an oversized or
// structured value by a client that made one up.
const ACCOUNT_TOKEN_RE = /^[A-Za-z0-9-]{8,64}$/;

function assertedAccountToken(value) {
  const token = String(value || '').trim();
  return ACCOUNT_TOKEN_RE.test(token) ? token : '';
}

// A refresh only proves the token is still valid and reports the current
// balance — it never re-grants credit. Granting only ever happens once, at
// verify time, guarded by the idempotency key in creditTopUp.
function refreshEndpoint(body, backing) {
  const claims = assertTokenCurrent(verifyToken(body?.token, config.tokenSecret), backing);
  // src rides along unchanged: a refresh proves the token is still live, not
  // that the session behind it got any stronger.
  return json(200, {
    ...entitlementResponse(claims.sub, claims.platform, claims.productId, backing,
      { src: claims.src, priorClaims: claims }),
    ...recoveryLink(body, claims.platform, claims.sub, backing)
  });
}

// Links the id this device can work out again after a reinstall
// (`recoveryToken`) to the balance the caller has just proved is theirs, with
// a signed token on refresh or a store receipt on verify. That order is the
// security of it: naming someone else's device can only point that device at
// the caller's own balance, never the caller at theirs. /recover, which has no
// proof, never links.
//
// `recoveryLinked` is only sent when asked, and an older client ignores it.
function recoveryLink(body, platform, subject, backing) {
  const recoveryToken = assertedAccountToken(body?.recoveryToken);
  if (!recoveryToken) return {};
  const hash = subjectFor(platform, recoveryToken);
  // The derived id already is the account id: found without a link.
  return { recoveryLinked: hash === subject || linkRecovery(hash, subject, backing) };
}

// Every balance the ids in a recover or delete request lead to: each id's own,
// and any linked to it. Nothing here writes.
function recoverableSubjects(platform, body, asserted, backing) {
  const ids = [asserted, assertedAccountToken(body?.recoveryToken)].filter(Boolean);
  const subjects = new Set();
  for (const id of ids.flatMap(accountTokenCandidates)) {
    const own = subjectFor(platform, id);
    for (const subject of [own, ...recoverySubjects(own, backing)]) {
      if (hasBalanceRecord(subject, backing)) subjects.add(subject);
    }
  }
  return [...subjects];
}

// Credits a top-up exactly once per store purchase (keyed by the
// transaction/order id, never combined with subject — the same account tops
// up repeatedly, but each individual purchase is creditable only once).
//
// Returns the subject the money is on: the caller's, when this call is what
// credited it, and otherwise the one named on the existing credit record.
// Those differ whenever the bearer override redirected the original credit,
// and the record is the one that knows — see the note in verifyEndpoint.
async function creditTopUp(platform, subject, result, backing, deps = {}) {
  const existing = getCreditRecord(platform, result.creditId, backing);
  const owner = (existing && existing.subject) || subject;
  if (!existing) {
    const topUp = findTopUp(platform, result.productId);
    const faceMicros = topUp ? creditMicrosForTopUp(platform, topUp.priceGbp) : 0;

    // A sandbox purchase is genuine — Apple signed it, the bundle matches, the
    // transaction id dedupes — but it moved no money and can be repeated for
    // free, so it credits only up to a lifetime ceiling per subject. Beyond
    // that it still verifies and still reports success, which is what keeps
    // App Review's own repeat purchases from looking broken; it just adds
    // nothing. Production purchases never touch any of this.
    //
    // Two ceilings, and the lower wins: the per-subject lifetime cap, and a
    // daily budget across every subject. The first alone is no bound at all
    // against someone who mints a fresh account UUID per purchase — the
    // subject is the client's to choose — so the second is the one that
    // actually caps what sandbox can cost us.
    const sandbox = result.environment === 'sandbox';
    let creditMicros = faceMicros;
    if (sandbox) {
      const subjectHeadroom = Math.max(0, sandboxCreditCapMicros(platform) - getSandboxCreditMicros(subject, backing));
      const dailyHeadroom = Math.max(0, sandboxDailyBudgetMicros(platform) - getSandboxDailyMicros(backing));
      creditMicros = Math.min(faceMicros, subjectHeadroom, dailyHeadroom);
      if (creditMicros < faceMicros) {
        logEvent('sandbox_credit_capped', {
          subject, faceMicros, creditMicros,
          limitedBy: dailyHeadroom < subjectHeadroom ? 'daily_budget' : 'subject_cap'
        });
      }
    }

    const record = {
      subject,
      productId: result.productId,
      creditMicros,
      creditedAt: Date.now(),
      refunded: false,
      creditId: result.creditId,
      purchaseToken: result.purchaseToken || null,
      orderId: result.creditId,
      // Kept on the record so a refund clawback deducts what was actually
      // credited, and so a capped purchase is legible in an audit rather than
      // looking like a pricing bug.
      ...(sandbox ? { environment: 'sandbox', faceMicros } : {}),
      // Whether this was a redeemed promo code rather than a sale, so the
      // operator stats can count it as credit given away, not credit sold.
      promo: Boolean(result.isPromo)
    };
    // One batch: the idempotency marker and the credit land on disk together
    // or not at all. Written separately, a failed flush after the marker used
    // to leave a purchase recorded as credited with no balance behind it, and
    // every retry then saw the marker and added nothing.
    inBatch(backing, () => {
      markCredited(platform, result.creditId, record, backing);
      if (result.purchaseToken && result.purchaseToken !== result.creditId) {
        markCredited(platform, result.purchaseToken, record, backing);
      }
      if (creditMicros > 0) {
        if (sandbox) {
          addSandboxCreditMicros(subject, creditMicros, backing);
          addSandboxDailyMicros(creditMicros, backing);
        }
        adjustBalance(subject, creditMicros, backing);
      }
    });
  }
  if (platform === 'google') {
    // Google's own authoritative "this token is spent" record — insurance
    // alongside the idempotency key above, not the primary guard.
    try {
      await (deps.consumeGoogle || consumePurchase)(result.productId, result.purchaseToken);
    } catch (e) {
      console.error('[intention] Google consume failed (balance already credited)', e);
    }
  }
  return owner;
}

// ---- Refund Webhooks ------------------------------------------------------

async function appleWebhookEndpoint(body, deps, backing) {
  const signedPayload = body?.signedPayload;
  if (!signedPayload) {
    return json(400, { error: 'signedPayload is required', code: 'bad_request' });
  }

  const verifier = deps.verifyAppleJWS || (config.allowUnverifiedReceipts ? (jws) => decodeJWS(jws).payload : verifyAppleJWS);
  let notification;
  try {
    notification = verifier(signedPayload);
  } catch (e) {
    if (e instanceof VerificationError) {
      return json(401, { error: e.message, code: e.code });
    }
    throw e;
  }

  const notificationType = notification?.notificationType;
  const signedTransactionInfo = notification?.data?.signedTransactionInfo;

  if (signedTransactionInfo) {
    let info;
    try {
      info = verifier(signedTransactionInfo);
    } catch (e) {
      if (e instanceof VerificationError) {
        return json(401, { error: e.message, code: e.code });
      }
      throw e;
    }

    // Any Apple-signed transaction passes the JWS walk — including other
    // developers' — so without this check anyone could replay a foreign
    // signed transaction and trigger a clawback here.
    const bundleId = info.bundleId || notification?.data?.bundleId || '';
    if (bundleId && bundleId !== config.apple.bundleId) {
      return json(401, { error: 'notification is for a different app', code: 'unauthorized' });
    }
    // A sandbox notification is genuine Apple traffic during TestFlight
    // testing, so acknowledge rather than 401 (Apple retries on non-2xx) —
    // but it must never claw back production credit.
    const environment = info.environment || notification?.data?.environment || '';
    if (environment && String(environment).toLowerCase() !== 'production' && config.apple.environment !== 'sandbox') {
      return json(200, { ok: true, processed: false, reason: 'non-production environment' });
    }

    const transactionId = String(info.transactionId || info.originalTransactionId || '');
    const appAccountToken = info.appAccountToken || '';
    const productId = info.productId || '';

    if (notificationType === 'REFUND' || notificationType === 'REVOKE' || info.revocationDate) {
      // The credit record first, the notification's own token second — the
      // same order the Play webhook below uses, and for a stronger reason
      // than symmetry. verifyEndpoint lets a live bearer redirect a credit
      // away from the store-attested account (the recovery case), so on a
      // refund the token Apple echoes back names the *device*, not the
      // balance the money landed in. Deducting from it would leave the
      // refunded user their credit and mint a phantom negative balance under
      // a subject that never bought anything — which /v1/entitlement/recover
      // would then happily hand to whoever holds that device's UUID, silently
      // eating their next top-up.
      const existing = getCreditRecord('apple', transactionId, backing);
      const subject = existing?.subject
        || (appAccountToken ? subjectFor('apple', appAccountToken) : null);
      const result = refundTopUp('apple', transactionId, { subject, productId }, backing);
      return json(200, { ok: true, refund: result });
    }
  }

  return json(200, { ok: true, processed: false, notificationType: notificationType || '' });
}

async function googleWebhookEndpoint(body, headers, deps, backing, query = {}) {
  const secret = config.google.webhookSecret;
  // Fail closed. This endpoint deducts credit, so an unconfigured secret used
  // to mean anyone could POST a voidedPurchaseNotification and claw back
  // another account's balance.
  if (!secret) {
    return json(503, {
      error: 'Refund webhook is not configured',
      code: 'not_configured'
    });
  }
  // Pub/Sub push subscriptions cannot set arbitrary request headers, so the
  // query parameter is the form that actually works for real RTDN traffic —
  // and the one DEPLOYMENT.md documents. The bearer header is kept for manual
  // testing. The body path that used to be read here never fired for real
  // Pub/Sub traffic (whose body is {message, subscription}) and put the secret
  // somewhere request-body logging would capture it.
  const authHeader = headers.authorization || headers.Authorization || '';
  const presented = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length)
    : (query.token || '');
  if (!safeEqualString(presented, secret)) {
    return json(401, { error: 'Unauthorized webhook request', code: 'unauthorized' });
  }

  if (body?.testNotification) {
    return json(200, { ok: true, test: true });
  }

  const messageData = body?.message?.data;
  if (!messageData) {
    return json(400, { error: 'message.data is required', code: 'bad_request' });
  }

  let payload;
  try {
    const jsonString = Buffer.from(messageData, 'base64').toString('utf8');
    payload = JSON.parse(jsonString);
  } catch (e) {
    return json(400, { error: 'Invalid message payload', code: 'bad_request' });
  }

  if (payload.testNotification) {
    return json(200, { ok: true, test: true });
  }

  const otp = payload.oneTimeProductNotification;
  const voided = payload.voidedPurchaseNotification;

  const isCanceled = (otp && Number(otp.notificationType) === 2) || Boolean(voided);
  if (!isCanceled) {
    return json(200, { ok: true, processed: false });
  }

  const purchaseToken = otp?.purchaseToken || voided?.purchaseToken || '';
  const orderId = voided?.orderId || '';
  const productId = otp?.sku || voided?.sku || '';

  const creditId = orderId || purchaseToken;
  if (!creditId) {
    return json(400, { error: 'No orderId or purchaseToken in notification', code: 'bad_request' });
  }

  let subject = null;
  const existing = getCreditRecord('google', creditId, backing) || (purchaseToken ? getCreditRecord('google', purchaseToken, backing) : null);
  if (existing?.subject) {
    subject = existing.subject;
  } else if (purchaseToken && (deps.verifyGoogle || hasGooglePlayCredentials())) {
    try {
      const verifier = deps.verifyGoogle || verifyGooglePurchase;
      const verified = await verifier({ purchaseToken, productId });
      if (verified?.obfuscatedExternalAccountId) {
        subject = subjectFor('google', verified.obfuscatedExternalAccountId);
      }
    } catch (e) {
      // Ignore if verification fails or already voided
    }
  }

  const result = refundTopUp('google', creditId, { subject, productId }, backing);
  return json(200, { ok: true, refund: result });
}

// How the caller of this response proved they were entitled to it. It is
// stamped into the token so a later route can tell the strength of the
// session in front of it apart, which `sub` alone cannot say:
//
//   'store'   — verified a store receipt (the paying device)
//   'account' — /v1/entitlement/recover, on a surviving account UUID alone
//
// Required rather than defaulted, and read out of an options object rather
// than a fifth positional, so a new mint site has to say how it proved itself.
// Nothing reads it to grant anything today; tokens from before the browser
// codes were removed may still carry 'link' or 'paper'.
function entitlementResponse(subject, platform, productId, backing, { src, priorClaims = null } = {}) {
  const balanceMicros = getBalanceMicros(subject, backing);
  const now = Date.now();
  // A refresh used to rebuild the payload from scratch, so every refresh
  // stamped a fresh full TTL — tokens were infinitely renewable. The original
  // issue time now rides along, and the lineage dies at the absolute
  // lifetime; the client then re-verifies from its stored receipt.
  const origIat = Number(priorClaims?.origIat) || now;
  const exp = Math.min(now + config.tokenTtlMs, origIat + config.tokenMaxLifetimeMs);
  const payload = {
    sub: subject,
    platform,
    productId,
    origIat,
    src,
    tv: getTokenVersion(subject, backing),
    exp
  };
  return {
    active: balanceMicros > 0,
    productId: productId || '',
    balanceMicros,
    balanceGbp: microsToGbp(balanceMicros),
    balanceCredits: microsToCredits(balanceMicros),
    // Echoed in the body as well as sealed in the token, so the client can
    // store it with the entitlement.
    src,
    // A token proves "known, verified purchaser," not "has balance" — it's
    // always issued so a zero-balance account can still refresh/top up.
    token: signToken(payload, config.tokenSecret, config.tokenTtlMs)
  };
}

// Checked after every verifyToken: a token whose version is behind the
// subject's current one has been revoked (bumpTokenVersion), whatever its exp
// says. Missing tv means a pre-versioning token, which counts as version 0.
function assertTokenCurrent(claims, backing) {
  if (Number(claims.tv || 0) !== getTokenVersion(claims.sub, backing)) {
    throw new TokenError('token has been revoked');
  }
  return claims;
}

function microsToGbp(micros) {
  return Math.round(micros / 10000) / 100;
}

// Turning a surviving account id back into a live entitlement.
//
// Everything else on this file wants proof of purchase, and after a reinstall
// there is none left to give: the top-up is a consumable, so its receipt was
// consumed at purchase, Play's INAPP query no longer returns it, and Apple's
// currentEntitlements excludes consumables by design. AppTransaction would
// prove the app was legitimately obtained, not that this person owns this
// balance — security theatre with a macOS and Android parity cost. So the
// account id is the credential, and the rate limits above are the control.
//
// It writes nothing, on either path. That is structural rather than a rule
// somebody has to remember: a hit only reads a balance and signs a token, and
// a miss only touches the in-memory rate limiter. It matters twice over —
// creating a zero balance on a miss would make every future guess of that same
// UUID succeed, and FileStore.set() serialises and fsyncs the entire ledger,
// so a writeable unauthenticated route is disk-write amplification.
function recoverEndpoint(body, backing, limiter, ip) {
  if (limiter.atLimit('recover-fail', ip || 'unknown', RECOVER_FAILS.limit)) {
    return rateLimited();
  }
  const platform = body?.platform;
  if (platform !== 'apple' && platform !== 'google') {
    return json(400, { error: `Unknown platform: ${platform}`, code: 'bad_request' });
  }
  const asserted = assertedAccountToken(body?.accountToken);
  if (!asserted) {
    return json(400, { error: 'accountToken is required', code: 'bad_request' });
  }

  const found = recoverableSubjects(platform, body, asserted, backing);
  if (found.length) {
    // The one with money on it: a spent balance must not hide a live one.
    const subject = found.reduce((best, s) =>
      (getBalanceMicros(s, backing) > getBalanceMicros(best, backing) ? s : best));
    logEvent('entitlement_recover', { subject, platform });
    return json(200, entitlementResponse(subject, platform, '', backing, { src: 'account' }));
  }

  // The subject, not the UUID: the UUID alone is what recovery accepts.
  logEvent('entitlement_recover_miss', { subject: subjectFor(platform, asserted), platform });
  limiter.record('recover-fail', ip || 'unknown', RECOVER_FAILS.windowMs);
  return json(404, {
    error: 'No coaching credit is attached to this device.',
    code: 'no_balance_for_account'
  });
}

// The user's own deletion request, from the app's Privacy card. Authenticated
// exactly as recover is — by the account UUID, which is what recover already
// accepts as enough to *spend* the balance, so it is enough to delete it.
//
// Every case-variant subject is forgotten, not just the first found: a
// balance and its reports may sit under different spellings of one UUID (see
// accountTokenCandidates). A subject with nothing on file is a 200 with
// `deleted: false` — the request is satisfied either way — but it is charged
// to recover's miss budget, so this cannot be used as a cheaper oracle.
function deleteEndpoint(body, backing, limiter, ip, reportStore) {
  if (limiter.atLimit('recover-fail', ip || 'unknown', RECOVER_FAILS.limit)) {
    return rateLimited();
  }
  const platform = body?.platform;
  if (platform !== 'apple' && platform !== 'google') {
    return json(400, { error: `Unknown platform: ${platform}`, code: 'bad_request' });
  }
  const asserted = assertedAccountToken(body?.accountToken);
  if (!asserted) {
    return json(400, { error: 'accountToken is required', code: 'bad_request' });
  }

  let deleted = false;
  let purchases = 0;
  let reportsRemoved = 0;
  for (const subject of recoverableSubjects(platform, body, asserted, backing)) {
    const result = forgetSubject(subject, backing);
    deleted = true;
    purchases += result.purchases;
    try {
      reportsRemoved += Number(reportStore?.forget?.(subject) || 0);
    } catch (e) {
      // The ledger is already forgotten; a report file we cannot rewrite is
      // logged for the operator rather than failing the user's request.
      console.error('[intention] report scrub failed', e);
    }
    logEvent('subject_forgotten', { subject, platform, forfeitMicros: result.balanceMicros, purchases: result.purchases });
  }

  if (!deleted) {
    limiter.record('recover-fail', ip || 'unknown', RECOVER_FAILS.windowMs);
  }
  return json(200, { ok: true, deleted, purchases, reports: reportsRemoved });
}

// subjectFor hashes the account token verbatim, and nothing normalises its
// case anywhere in the pipeline: Swift renders a UUID uppercase, Apple echoes
// appAccountToken back in whatever case it feels like, and a balance is keyed
// by whichever of those arrived first. Trying all three here is a read-only
// widening that costs two extra hash lookups; normalising subjectFor itself
// would re-key — and so orphan — every balance that already exists.
function accountTokenCandidates(token) {
  return [...new Set([token, token.toLowerCase(), token.toUpperCase()])];
}

// ---- Coaching proxy -------------------------------------------------------

async function chatEndpoint(headers, body, deps, backing, limiter) {
  const claims = assertTokenCurrent(verifyToken(bearer(headers), config.tokenSecret), backing);
  if (!limiter.check('chat', claims.sub, CHAT_LIMIT.limit, CHAT_LIMIT.windowMs)) {
    return rateLimited();
  }

  const messages = Array.isArray(body?.messages) ? body.messages : null;
  if (!messages || !messages.length) {
    return json(400, { error: 'messages are required', code: 'bad_request' });
  }
  if (messages.length > MAX_MESSAGES) {
    return json(400, { error: 'conversation too long', code: 'bad_request' });
  }
  for (const message of messages) {
    if (!message || typeof message.content !== 'string' || message.content.length > MAX_CONTENT_CHARS) {
      return json(400, { error: 'malformed message', code: 'bad_request' });
    }
    if (message.role !== 'user' && message.role !== 'assistant') {
      return json(400, { error: 'malformed message role', code: 'bad_request' });
    }
  }

  // `system` is either a bare string (older clients) or an array of up to
  // MAX_SYSTEM_BLOCKS text blocks — the array form lets the client mark its
  // stable prompt prefix cacheable ({ text, cache: true }) while the volatile
  // suffix stays uncached. Both normalize to a block array here so llm.js
  // only ever sees one shape. Validate rather than coerce: anything else is a
  // malformed request, not an empty prompt.
  let system = [];
  if (typeof body.system === 'string') {
    if (body.system) system = [{ text: body.system }];
  } else if (Array.isArray(body.system)) {
    if (body.system.length > MAX_SYSTEM_BLOCKS) {
      return json(400, { error: 'too many system blocks', code: 'bad_request' });
    }
    for (const block of body.system) {
      if (!block || typeof block !== 'object' || Array.isArray(block) || typeof block.text !== 'string') {
        return json(400, { error: 'system must be a string or an array of text blocks', code: 'bad_request' });
      }
    }
    system = body.system.map(b => (b.cache ? { text: b.text, cache: true } : { text: b.text }));
  } else if (body.system !== undefined) {
    return json(400, { error: 'system must be a string or an array of text blocks', code: 'bad_request' });
  }
  const systemChars = system.reduce((sum, b) => sum + b.text.length, 0);
  if (systemChars > MAX_SYSTEM_CHARS) {
    return json(400, { error: 'system prompt too long', code: 'bad_request' });
  }

  if (body.tools !== undefined && !Array.isArray(body.tools)) {
    return json(400, { error: 'tools must be an array', code: 'bad_request' });
  }
  const rawTools = body.tools || [];
  if (rawTools.length > MAX_TOOLS) {
    return json(400, { error: 'too many tools', code: 'bad_request' });
  }
  const tools = [];
  for (const tool of rawTools) {
    if (!tool || typeof tool.name !== 'string' || !TOOL_NAME_RE.test(tool.name)) {
      return json(400, { error: 'malformed tool name', code: 'bad_request' });
    }
    if (tool.description !== undefined &&
        (typeof tool.description !== 'string' || tool.description.length > MAX_TOOL_DESCRIPTION_CHARS)) {
      return json(400, { error: 'malformed tool description', code: 'bad_request' });
    }
    const schema = sanitizeToolSchema(tool.schema === undefined ? { type: 'object' } : tool.schema);
    if (schema === INVALID_SCHEMA || JSON.stringify(schema).length > MAX_TOOL_SCHEMA_CHARS) {
      return json(400, { error: 'malformed tool schema', code: 'bad_request' });
    }
    tools.push({ name: tool.name, description: tool.description || '', schema });
  }

  const rawTier = body?.tier;
  if (rawTier !== undefined && rawTier !== 'default' && rawTier !== 'fast') {
    return json(400, { error: 'unknown tier', code: 'bad_request' });
  }
  const isFast = rawTier === 'fast';
  const resolvedModel = isFast ? config.llm.fastModel : config.llm.model;
  const resolvedMaxTokens = isFast ? config.llm.fastMaxTokens : config.llm.maxTokens;

  // The aggregate bound is what actually caps upstream cost — see the
  // constants above for why per-field caps alone are not enough.
  const totalChars = systemChars
    + messages.reduce((sum, m) => sum + m.content.length, 0)
    + JSON.stringify(tools).length;
  if (totalChars > MAX_TOTAL_INPUT_CHARS) {
    return json(400, { error: 'request too large', code: 'bad_request' });
  }

  const holds = deps.reservations || reservations;

  // Everything from here to holds.acquire() runs with no await, so no other
  // request can interleave and see this balance before it is spoken for. See
  // reservations.js — that atomicity is the whole fix.
  if (holds.inFlight(claims.sub) >= MAX_INFLIGHT_PER_SUBJECT) {
    return json(429, {
      error: 'Too many coaching requests in flight. Wait for the last one to finish.',
      code: 'too_many_inflight'
    });
  }
  const estimateMicros = estimateCostMicros({ systemChars, messages, tools, model: resolvedModel, maxTokens: resolvedMaxTokens });
  const availableMicros = getBalanceMicros(claims.sub, backing) - holds.heldMicros(claims.sub);
  if (availableMicros <= 0) {
    return json(402, {
      error: "You're out of coaching credit. Buy more to keep talking to your coach.",
      code: 'balance_exhausted',
      balanceMicros: 0,
      balanceGbp: 0,
      balanceCredits: 0
    });
  }
  holds.acquire(claims.sub, estimateMicros);

  const llm = deps.callCoachLLM || callCoachLLM;
  const usageCounters = deps.chatUsage || chatUsage;
  let result;
  try {
    result = isFast
      ? await llm({ system, messages, tools }, { model: resolvedModel, maxTokens: resolvedMaxTokens })
      : await llm({ system, messages, tools });
  } catch (e) {
    if (e instanceof UpstreamError) usageCounters.recordUpstreamError();
    throw e;
  } finally {
    // Must run on the error path too, or a failed upstream call leaves credit
    // held against a request that will never bill.
    holds.release(claims.sub, estimateMicros);
  }

  // Deducted after the fact, from the real cost of what was just used. The
  // check above admits on `available > 0` rather than `>= estimate`, so a
  // message can still push the balance slightly negative — that's the intended
  // prepaid-metering behaviour, and it corrects itself on the next top-up. What
  // the hold adds is a bound: the overdraft is at most one estimate no matter
  // how many requests arrive at once, where before it was unbounded.
  const usage = result.usage || {};
  usageCounters.recordCall(claims.sub, usage);
  const costMicros = priceMicros(usage, resolvedModel);
  const newBalance = adjustBalance(claims.sub, -costMicros, backing);
  // estimate-vs-actual is how the reservation's overdraft bound gets verified
  // against production traffic; a persistent estimate < actual would mean the
  // hold no longer covers the worst case. The cache token fields are what
  // makes real cache hit rates observable from the logs.
  logEvent('llm_spend', {
    subject: claims.sub,
    ...(isFast ? { tier: 'fast' } : {}),
    estimateMicros,
    costMicros,
    inputTokens: usage.inputTokens || 0,
    outputTokens: usage.outputTokens || 0,
    cacheReadTokens: usage.cacheReadTokens || 0,
    cacheWriteTokens: usage.cacheWriteTokens || 0,
    balanceMicros: newBalance
  });

  return json(200, {
    text: result.text || '',
    toolCalls: result.toolCalls || [],
    balanceMicros: newBalance,
    balanceGbp: microsToGbp(newBalance),
    balanceCredits: microsToCredits(newBalance)
  });
}

// The cache token counts are ADDITIVE to inputTokens: Anthropic's
// input_tokens excludes cache_read_input_tokens and cache_creation_input_tokens,
// so the billable input is the sum of all three, each at its own rate. Models
// whose pricing entry has no cache rates fall back to the plain input rate.
function priceMicros({ inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 } = {}, model = config.llm.model) {
  const pricing = config.llm.pricing[model] || config.llm.pricing.default;
  const costUsd = (
    inputTokens * pricing.inputPerMillionUsd
    + cacheReadTokens * (pricing.cacheReadPerMillionUsd ?? pricing.inputPerMillionUsd)
    + cacheWriteTokens * (pricing.cacheWritePerMillionUsd ?? pricing.inputPerMillionUsd)
    + outputTokens * pricing.outputPerMillionUsd
  ) / 1_000_000;
  return Math.ceil(costUsd * config.llm.usdToGbpRate * config.llm.marginMultiplier * 1_000_000);
}

// Worst case for the call about to be made, used only to size the hold. Output
// is bounded server-side by config.llm.maxTokens (or fastMaxTokens for fast
// tier), which llm.js sends to every provider (max_tokens to Anthropic,
// max_completion_tokens to OpenAI) and the client cannot raise,
// and input by the request caps above, so this is a real ceiling rather than a
// guess. ~4 chars per token is the usual rough ratio; erring high is safe here
// because the hold is released as soon as the call returns. All estimated
// input is priced at the cache-WRITE rate (1.25x the plain input rate): the
// most expensive real outcome is the whole prompt being written to cache, so
// this keeps the estimate a true ceiling over every cache mix.
function estimateCostMicros({ systemChars, messages, tools, model = config.llm.model, maxTokens = config.llm.maxTokens }) {
  const chars = systemChars
    + messages.reduce((sum, m) => sum + (m.content?.length || 0), 0)
    + JSON.stringify(tools || []).length;
  return priceMicros({ cacheWriteTokens: Math.ceil(chars / 4), outputTokens: maxTokens }, model);
}

// Tool schemas reach the provider verbatim as input_schema, so bound their
// depth and strip prototype-polluting keys before anything downstream walks
// or merges them. Returns INVALID_SCHEMA when the shape is unacceptable.
const INVALID_SCHEMA = Symbol('invalid schema');
const FORBIDDEN_SCHEMA_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeToolSchema(node, depth = 0) {
  if (depth > MAX_TOOL_SCHEMA_DEPTH) return INVALID_SCHEMA;
  if (Array.isArray(node)) {
    const out = [];
    for (const item of node) {
      const clean = sanitizeToolSchema(item, depth + 1);
      if (clean === INVALID_SCHEMA) return INVALID_SCHEMA;
      out.push(clean);
    }
    return out;
  }
  if (node && typeof node === 'object') {
    const out = {};
    for (const key of Object.keys(node)) {
      if (FORBIDDEN_SCHEMA_KEYS.has(key)) continue;
      const clean = sanitizeToolSchema(node[key], depth + 1);
      if (clean === INVALID_SCHEMA) return INVALID_SCHEMA;
      out[key] = clean;
    }
    return out;
  }
  if (node === null || ['string', 'number', 'boolean'].includes(typeof node)) return node;
  return INVALID_SCHEMA; // functions/symbols can't appear in JSON bodies anyway
}

// ---- Operator --------------------------------------------------------------

// Revokes every token a subject holds, at once — for a leaked token, a
// compromised account UUID, or abuse. It is a route rather than a script
// against the state file because the running process owns that file: its Map
// is the authority and it rewrites the whole file on its next mutation, so a
// bump written by a second process would be silently overwritten within
// seconds and never seen by verify in the meantime.
//
// It only revokes. The balance is untouched, and the subject can still
// re-verify a receipt or recover by account UUID — revocation ends sessions,
// it does not take anything away. Disabled unless INTENTION_ADMIN_SECRET is
// set to something long; compared in constant time.
//
// Body: { subject } (the hashed id the logs carry), or { platform,
// accountToken } to derive it the same way verify does.
const ADMIN_SECRET_MIN_CHARS = 32;

// Null when the caller is the operator; otherwise the response to send.
function adminGate(headers) {
  const secret = config.adminSecret;
  if (!secret || secret.length < ADMIN_SECRET_MIN_CHARS) {
    return json(404, { error: 'Not found', code: 'not_found' });
  }
  if (!safeEqualString(bearer(headers), secret)) {
    return json(401, { error: 'Unauthorized', code: 'unauthorized' });
  }
  return null;
}

// A subject given directly, or derived from platform + account UUID the way
// verify derives it. Empty when neither is well formed.
function adminSubject(subject, platform, accountToken) {
  let s = typeof subject === 'string' ? subject.trim() : '';
  if (!s && (platform === 'apple' || platform === 'google')) {
    const token = assertedAccountToken(accountToken);
    if (token) s = subjectFor(platform, token);
  }
  return /^[0-9a-f]{32}$/.test(s) ? s : '';
}

function adminRevokeEndpoint(headers, body, backing) {
  const denied = adminGate(headers);
  if (denied) return denied;

  const subject = adminSubject(body?.subject, body?.platform, body?.accountToken);
  if (!subject) {
    return json(400, { error: 'subject (or platform + accountToken) is required', code: 'bad_request' });
  }

  const tokenVersion = bumpTokenVersion(subject, backing);
  logEvent('tokens_revoked', { subject, tokenVersion, by: 'admin' });
  return json(200, { ok: true, subject, tokenVersion });
}

// Moves a whole balance from one subject to another, for a user stranded by
// a changed device ID (an Android reinstall mints a new account UUID, and
// recovery has nothing to match). Operator-only and explicit on purpose:
// doing this automatically inside recovery would hand the balance to
// whichever fresh install asked first. The new device's subject is in the
// entitlement_recover_miss log line its failed recovery wrote.
//
// Body: { from, to } as subjects, or { fromPlatform, fromAccountToken } /
// { toPlatform, toAccountToken }; optional { platform, purchaseTokens: [...] }
// re-points those purchases' credit records at the new subject, so a later
// refund claws back from the account that now holds the credit.
function adminMoveBalanceEndpoint(headers, body, backing) {
  const denied = adminGate(headers);
  if (denied) return denied;

  const from = adminSubject(body?.from, body?.fromPlatform, body?.fromAccountToken);
  const to = adminSubject(body?.to, body?.toPlatform, body?.toAccountToken);
  if (!from || !to || from === to) {
    return json(400, { error: 'two different subjects (from, to) are required', code: 'bad_request' });
  }
  const recordPlatform = body?.platform;
  const purchaseTokens = Array.isArray(body?.purchaseTokens)
    ? body.purchaseTokens.filter(t => typeof t === 'string' && t)
    : [];
  if (purchaseTokens.length && recordPlatform !== 'apple' && recordPlatform !== 'google') {
    return json(400, { error: 'platform is required with purchaseTokens', code: 'bad_request' });
  }

  const balance = getBalanceMicros(from, backing);
  let repointed = 0;
  inBatch(backing, () => {
    if (balance > 0) {
      adjustBalance(to, balance, backing);
      adjustBalance(from, -balance, backing);
    }
    for (const token of purchaseTokens) {
      const rec = getCreditRecord(recordPlatform, token, backing);
      if (rec && rec.subject === from) {
        rec.subject = to;
        markCredited(recordPlatform, token, rec, backing);
        repointed += 1;
      }
    }
  });
  logEvent('balance_moved', { from, to, balance, repointed, by: 'admin' });
  return json(200, { ok: true, from, to, balanceMicros: balance, repointed });
}

// Aggregate counts for the operator dashboard; see stats.js. Read-only apart
// from the throttled health-probe write it shares with /health.
function adminStatsEndpoint(headers, backing, usage) {
  const denied = adminGate(headers);
  if (denied) return denied;
  return json(200, buildStats({ backing, usage, storeHealthy: probeStore(backing) }));
}

// ---- Reports --------------------------------------------------------------

const MAX_REPORT_CHARS = 4_000;
const MAX_REPORT_NOTE_CHARS = 1_000;

// A user reporting something the coach said. Play's AI-Generated Content policy
// requires the affordance and requires that reports "inform content filtering
// and moderation" — which they can't do if they land somewhere unreadable, so
// this both keeps the report and emits it as a log event. Kept in reports.js's
// own size-bounded file, never the ledger: this route is unauthenticated, and
// a ledger write re-serialises every balance.
//
// That log line is the one deliberate exception to log.js's rule against
// logging message content. It is narrow and it is consented: the client says in
// plain words, on the sheet, exactly what it is about to send, and nothing
// reaches here that a user did not choose to send.
//
// Unauthenticated by design — see the IP_LIMITS note. A token is used when one
// is presented, purely so a repeat reporter can be recognised across reports,
// and a bad token is ignored rather than rejected: losing the report would be
// worse than losing the attribution.
function reportEndpoint(headers, body, reportStore) {
  const reported = clampReportText(body && body.reported, MAX_REPORT_CHARS);
  if (!reported) {
    return json(400, { error: 'Nothing to report', code: 'invalid_request' });
  }

  let subject = '';
  const token = bearer(headers);
  if (token) {
    try {
      subject = verifyToken(token, config.tokenSecret).sub || '';
    } catch (e) {
      subject = '';
    }
  }

  const record = {
    reported,
    prompt: clampReportText(body && body.prompt, MAX_REPORT_CHARS),
    note: clampReportText(body && body.note, MAX_REPORT_NOTE_CHARS),
    provider: clampReportText(body && body.provider, 64),
    model: clampReportText(body && body.model, 128),
    subject,
    at: new Date().toISOString()
  };

  const id = newRequestId();
  try {
    reportStore.add({ id, ...record });
  } catch (e) {
    // A full or unmounted volume must not swallow the report — the log line
    // below is what actually gets read, so carry on and let it through.
    console.error('[intention] report store write failed', e);
  }
  logEvent('coach_report', { id, ...record });

  // 200 rather than 204: index.js writes a JSON body for every reply, and a
  // 204 carrying one is a protocol violation waiting to confuse a proxy.
  return json(200, { ok: true });
}

function clampReportText(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

// ---- helpers --------------------------------------------------------------

function bearer(headers) {
  const raw = headers.authorization || headers.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(raw);
  return match ? match[1].trim() : '';
}

function json(status, body) {
  return { status, body };
}

function rateLimited() {
  return json(429, { error: 'Too many requests. Slow down and try again shortly.', code: 'rate_limited' });
}
