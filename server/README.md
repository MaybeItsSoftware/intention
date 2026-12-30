# Intention backend

The hosted half of Intention's coach. It exists because App Store Review
Guideline 3.1.1 requires access to in-app features to be sold through In-App
Purchase — so Intention holds the LLM provider key, sells coaching credit
through Apple and Google as a repurchasable consumable top-up (not a
subscription), and proxies coaching calls against whatever balance that
credit left.

Zero dependencies: Node 20+, `node:http`, `node:crypto`, and `fetch`.

```bash
cp .env.template .env   # fill in the secrets below
npm start               # or: npm run dev
```

Secrets live in Doppler (project `intention`: `dev` locally, `prd` synced to
Railway). Run `doppler setup` once from the repo root — `doppler.yaml` scopes
`server/` to `dev` — then `npm run dev:doppler` instead of keeping a `.env`.
Doppler's variables win over any leftover `.env` (Node never lets
`--env-file` override the real environment), but delete it anyway so a stale
key can't fill a gap.

## What it does

1. **Verifies a purchase.** The app sends the receipt its store gave it — a
   StoreKit signed transaction (JWS) on Apple, a purchase token on Play. Apple
   receipts are checked against the certificate chain in the JWS, with the root
   pinned to Apple's, and then re-read through the App Store Server API's Get
   Transaction Info for a refund. Play tokens are exchanged with the Play
   Developer API's one-time-products endpoint. Each purchase is credited
   exactly once (keyed by the transaction/order id). The credited amount is
   never the store price 1:1 — `creditMicrosForTopUp()` in
   `server/src/config.js` nets out the store's commission
   (`storeCommission.apple`/`.google`) and Intention's own margin
   (`topUpSkimRate`) first, so the store's cut is never handed out as free
   coaching credit. The balance is shown to users as "coaching credits"
   (`creditsPerGbp`), not a £ figure — a currency amount would look like a
   broken conversion once it no longer matches the price paid 1:1.
2. **Mints an entitlement token.** A short HMAC-signed statement — account
   subject and product — that the client sends on every coaching call. It
   proves "known, verified purchaser," not "has balance": balance is always
   looked up live, so the token's life (`INTENTION_TOKEN_TTL_MS`) is long and
   carries no financial risk the way a subscription token's would.
3. **Proxies the coach.** `/v1/chat` checks the balance is positive, forwards
   the conversation to the LLM under Intention's key, then deducts the actual
   cost of that call (computed from token usage × per-model pricing, converted
   to GBP, with a small margin buffer) from the balance. Request/response
   shapes match the client's own provider adapters, so the app's gate logic is
   identical on both routes. `system` is either a bare string or an array of
   up to 4 `{ text, cache? }` blocks — `cache: true` marks an Anthropic
   prompt-cache breakpoint, and cached input is billed at the provider's own
   cheaper read / premium write rates rather than the flat input rate.

## Routes

| Route | Auth | Purpose |
|-------|------|---------|
| `GET /health` | — | Liveness |
| `GET /health/ai` | — | AI readiness probe: tiny tool-less call through the configured LLM (6s timeout) → 200 `{ ok: true }` or 503 `llm_unavailable` |
| `POST /v1/entitlement/verify` | — | `{ platform, receipt, accountToken?, recoveryToken? }` → credits the top-up (once), returns entitlement + token |
| `POST /v1/entitlement/refresh` | — | `{ token, recoveryToken? }` → re-checked token, live balance (never re-grants) |
| `POST /v1/entitlement/recover` | — | `{ platform, accountToken, recoveryToken? }` → entitlement + token for a balance that already exists, or 404 `no_balance_for_account` |
| `POST /v1/entitlement/delete` | — | `{ platform, accountToken, recoveryToken? }` → the in-app "Delete my coaching data". Deletes the balance and sandbox ledger, strips the subject and purchase token from its purchase records (the order-id keys stay, so a receipt can't be credited twice), drops its coach reports, and revokes its tokens. `{ deleted: false }` when nothing is on file, which counts toward recover's miss lockout |
| `POST /v1/chat` | Bearer | `{ system, messages, tools }` → `{ text, toolCalls, balanceMicros, balanceGbp }` |
| `POST /v1/webhooks/apple` | Apple JWS | App Store Server Notifications V2 (refund/revocation clawback) |
| `POST /v1/webhooks/google` | Token / PubSub | Google Play RTDN (refund/cancellation clawback) |
| `POST /v1/report` | — (Bearer optional) | `{ reported, prompt?, note?, provider?, model? }` → a user's report of something the coach said |
| `POST /v1/admin/revoke` | Bearer `INTENTION_ADMIN_SECRET` | `{ subject }` or `{ platform, accountToken }` → revokes every token the subject holds (balance untouched). 404 unless the secret is set and ≥ 32 chars |
| `POST /v1/admin/move-balance` | Bearer `INTENTION_ADMIN_SECRET` | `{ from, to }` (subjects, or `fromPlatform`/`fromAccountToken` and `toPlatform`/`toAccountToken`), optional `{ platform, purchaseTokens }` → moves a whole balance to a reinstalled device and re-points the named purchase records |
| `GET /v1/admin/stats` | Bearer `INTENTION_ADMIN_SECRET` | Aggregate counts for the operator dashboard — see [Operator stats](#operator-stats). 120/hour/IP |

`/health/ai` is unauthenticated, so its result is cached (5 minutes on success,
1 minute on failure), concurrent probes share one in-flight call, and callers
are rate-limited by IP like `/health`.

A refund clawback (either webhook) also revokes the refunded subject's
tokens, so nothing minted on the refunded money keeps working; the client
re-verifies or recovers and gets a token against the balance as it now
stands. Recovery never revokes.

Error responses carry a `code` the client acts on: `entitlement_invalid` (401)
and `entitlement_expired` (402) send the user back to the paywall,
`balance_exhausted` (402) does too — running out of credit is exactly as much
a "go buy more" state as an unverifiable purchase — and `upstream_unavailable`
(503) means the store, not the account, is the problem, so nobody gets locked
out over it.

## Getting a balance back

A top-up is a consumable. Its receipt is consumed at purchase, Play's INAPP
query stops returning it, and Apple's `currentEntitlements` excludes
consumables by design — so once a device is reinstalled or replaced there is
no receipt left for `/v1/entitlement/verify` to check, and no live token for
`/v1/entitlement/refresh` to renew. Without a way back in, paid credit is
orphaned. These routes exist for that, and they cover a reinstall on the same
device, not a lost one:

- **The account id survived.** Apple keeps it in the Keychain
  (`kSecAttrSynchronizable`), Android in `intention_billing.xml`, which Auto
  Backup restores. `POST /v1/entitlement/recover` takes that id and mints a
  token if — and only if — a `balance:` record already exists for it. It is
  *presence*, not a positive balance: someone who spent down to exactly zero
  still recovers, so their next top-up lands in the same balance instead of a
  new one. The account id is the whole credential here, because no other proof
  survives; 30 requests/hour/IP plus a 10-miss/hour/IP lockout is what stands
  in front of it, and the endpoint **writes nothing on either the hit or the
  miss path** — a miss that created a zero balance would make every later
  guess of that UUID succeed.

- **Android with backup off.** Nothing the app stores survives, so the app
  derives the same id again: a hash of `ANDROID_ID` (`DeviceRecoveryId.kt`),
  which survives an uninstall but not a factory reset or a change of signing
  key. New installs use it as their account id. An install that already had a
  random id sends the derived one as `recoveryToken` on `/verify` and
  `/refresh`, and the server keeps a `recovery:` link from its hash to that
  balance. Links are only made there, where a receipt or signed token has
  proved the balance is the caller's, so nobody can point their own device at
  someone else's credit. `/recover` follows links but never makes one.

If nothing survived — a new device, or a wiped one without its backup — the
credit is gone. There is no account, email or code behind a balance.

Tokens carry a `src` claim saying how the session proved itself: `store`
(verified a store receipt) or `account` (`/v1/entitlement/recover`). A refresh
carries it forward unchanged, and it is echoed in the response body as well as
sealed in the token.

### Which subject a verify answers for

`/v1/entitlement/verify` accepts an optional bearer token, and when it is
valid, current and for the same platform, that token's subject is credited
instead of the store-attested one. This is what stops a device that recovered
its account from splitting in two: it holds a token for one subject while its
freshly generated local UUID attests as another, so without the override its
next top-up would credit a balance the user cannot see. The override is
additive-only and can only ever name a subject the caller already holds a live
token for.

The bearer is only half of it, because the path the override exists for is
also the path with no bearer on it. Tokens age out at
`INTENTION_TOKEN_MAX_LIFETIME_MS`; `billing.js`'s `refreshEntitlement` then
falls back to re-verifying the stored receipt, and that call sends no
`Authorization` header. So **for a transaction that was already credited, the
response names the subject on the credit record**, not the attested one. The
credit record is the authority on where money landed — the refund clawback
already reads it the same way — and it needs no live credential to consult.
That is not a new way to read a stranger's balance: an ordinary receipt
carries the buyer's own `appAccountToken`, so possessing one already resolves
to their subject.

**Residual gap, deliberately not closed.** A *new* top-up from a recovered
device still needs the client to attach its bearer, because a never-before-
seen transaction has no credit record to resolve from. Closing that would mean
a durable attested-subject → owning-subject alias, and the only session that
could ever write one is a recovery session — which is precisely the session
that must not be able to permanently re-point a device at another account.

## Configuration

See [`.env.template`](.env.template). `INTENTION_TOKEN_SECRET` and either
`INTENTION_LLM_API_KEY` or OpenAI Workload Identity Federation
(`OPENAI_IDENTITY_PROVIDER_ID` + `OPENAI_SERVICE_ACCOUNT_ID`, which exchanges a
Cloud Run GCP metadata OIDC token at `https://auth.openai.com/oauth/token` for
short-lived bearer tokens) are required and the server refuses to start without
them. With `NODE_ENV` unset or `production`, so are `APPLE_ISSUER_ID`,
`APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` (and the key must parse): Apple receipts
are refused (503 `upstream_unavailable`) rather than credited on their
signature alone, because a signed transaction stays validly signed after Apple
refunds it — only Get Transaction Info can say otherwise. In development they
are a warning. Missing Play credentials are a warning everywhere: Play
purchases can't be verified until `GOOGLE_CLIENT_EMAIL` / `GOOGLE_PRIVATE_KEY`
are set.

Apple's JWS check is the full StoreKit one: `alg` must be `ES256`, `x5c` must
be exactly leaf/intermediate/root, every link must verify against the next and
be in date, the root must be one of Apple's pinned roots, the intermediate and
root must be CAs and the leaf must not be, the intermediate must carry Apple's
WWDR marker (`1.2.840.113635.100.6.2.1`) and the leaf the receipt-signing
marker (`1.2.840.113635.100.6.11.1`). Malformed input of any kind is a 401,
never a 500. Every outbound store call has a 15 s timeout that surfaces as
`upstream_unavailable`.

The three top-up tiers, per-model LLM pricing, and the USD→GBP/margin
constants used to compute a deduction all live in `server/src/config.js` —
see the `topUps`/`llm.pricing`/`llm.usdToGbpRate`/`llm.marginMultiplier`
fields there; override via `INTENTION_TOPUPS`/`INTENTION_USD_TO_GBP_RATE`/
`INTENTION_MARGIN_MULTIPLIER` if the defaults ever need to change.

What a top-up actually credits is a second, separate calculation from what a
chat message deducts. `storeCommission.apple`/`.google` (default 15%/15% —
override via `INTENTION_APPLE_COMMISSION_RATE`/`INTENTION_GOOGLE_COMMISSION_RATE`)
and `topUpSkimRate` (default 20% — `INTENTION_TOPUP_SKIM_RATE`) both come off
a top-up's face price before any of it becomes spendable balance; see
`creditMicrosForTopUp()`. `creditsPerGbp` (default 1000 —
`INTENTION_CREDITS_PER_GBP`) is display-only, converting that spendable
balance into the token count shown on the paywall.

`INTENTION_ALLOW_UNVERIFIED_RECEIPTS=1` skips store verification for local work.
It is ignored unless `NODE_ENV=development`, and it is logged loudly at boot.

## Giving a tester credit

Promo codes, minted in the stores' own consoles, are the supported way to put
real credit on a real account without money changing hands — they work against
production, unlike the `INTENTION_ALLOW_TEST_PURCHASES` escape hatch, which
exists only for dev and staging deployments.

They have one hard prerequisite that is easy to discover too late: **Apple only
issues promo codes for in-app purchases that are already approved.** Until the
IAPs clear review there are no iOS codes to mint, and no amount of console
hunting will produce one. Google has no such restriction.

That gap is what the sandbox allowance covers. App Review and TestFlight both
transact in Apple's *sandbox* environment, and sandbox purchases are verified
and credited like any other — up to `INTENTION_SANDBOX_CREDIT_CAP_GBP` (default
£1) per account, for life. Enough for a reviewer or a tester to buy once, watch
the balance appear and talk to the coach; not enough for a free sandbox Apple
Account to become an unlimited supply of tokens. Set it to `0` to refuse
sandbox credit altogether.

The per-account cap alone is no bound, because the account is a UUID the
client chooses — a fresh one is a fresh cap. So sandbox credit is also capped
across *every* account at `INTENTION_SANDBOX_DAILY_BUDGET_GBP` (default £5) per
UTC day, priced the same way. Past either ceiling a sandbox purchase still
verifies and reports success; it just credits nothing.

- **App Store Connect** → your app → *Promo Codes*, or the in-app purchase's
  own promo code section. The tester redeems in the app (Settings → AI access →
  *Redeem a code*, which presents Apple's own sheet) or in the App Store app.
- **Play Console** → *Monetise* → *Promotions* → one-time product promo codes.
  The tester taps *Redeem a code*, which hands off to the Play Store, and the
  granted purchase is picked up when they come back.

Both land as an ordinary consumable purchase and credit the matching top-up
tier, so a code against `intention1pound` is worth exactly what a bought £1
top-up is worth (face value less commission and skim).

One wrinkle worth knowing: a redeemed code never goes through the app's own
purchase flow, so its transaction carries no `appAccountToken` /
`obfuscatedExternalAccountId` to key a balance by. The client sends its own
device-local UUID as `accountToken` on every verify to cover that; the store's
own token always wins when there is one, so a real sale can't be re-pointed.

## State

The credit balance ledger, purchase-idempotency records, and browser-linking
codes live in `src/store.js` behind a four-method
`get`/`set`/`delete`/`increment` interface with two backings:

- **`MemoryStore`** (default, no configuration): everything in a Map, lost on
  restart. Right for tests and local development — no file ever appears.
- **`FileStore`** (set `INTENTION_STATE_FILE=/data/intention-state.json`, on a
  mounted volume in production): the same Map as the live read/write path,
  with every mutation flushed to disk synchronously (write-temp, fsync,
  rename) before the call returns. A restart reloads it, so paid balances
  survive redeploys and a spent store receipt stays spent.

**Do not swap in an async backing (Redis, a network KV).** Every store method
is deliberately synchronous and callers rely on that: the balance reservation
in `/v1/chat` and the purchase-idempotency check are race-free only because
there is no `await` between check and write. An async store would make those
callers `async` and silently reopen the double-spend race the reservation
exists to close. If this ever outgrows one process, the swap target is a
synchronous embedded store (`node:sqlite`'s `DatabaseSync`), not Redis.

Rate-limit counters are deliberately kept out of the durable store — they are
high-churn and fine to lose on restart, and keeping them in memory is what
makes fsync-per-mutation affordable for the rare durable writes (purchases,
refunds, one deduction per chat message).

Coach reports are kept out of it too, since `/v1/report` is unauthenticated
and every ledger write re-serialises every balance. They go to
`intention-reports.jsonl` beside the state file (`src/reports.js`), appended
one line per report and rotated to `.1` at 5 MB, so disk use stays under
10 MB; with no state file, the last 500 are kept in memory. The
`coach_report` log line is still emitted for every one.

A durable write that fails (full or unmounted volume) never leaves memory
ahead of disk: `FileStore.batch()` journals every key a unit of work touches
and restores them all if the flush fails. A credit, and a refund, each write as
one batch, so a purchase is recorded as credited together with its balance or
not at all, and the client gets a 503 `store_unavailable` and retries.

## Operator stats

`GET /v1/admin/stats` is what the central admin dashboard polls (server-side)
for every app, so its envelope is generic rather than Intention-shaped:

```bash
curl -s -H "Authorization: Bearer $INTENTION_ADMIN_SECRET" \
  https://api.intention.maybeitssoftware.co.uk/v1/admin/stats
```

```json
{
  "app": "intention",
  "version": "intention-00042-abc",
  "generatedAt": "2026-11-28T12:00:00.000Z",
  "status": "ok",
  "metrics": [
    { "key": "accounts_total", "label": "Accounts", "value": 123, "unit": null, "window": null },
    { "key": "purchases_apple_24h", "label": "Apple purchases", "value": 4, "unit": null, "window": "24h" }
  ],
  "alerts": [
    { "level": "info", "message": "Chat counters are per instance and cover 6h since this instance started." }
  ]
}
```

Auth and limits are the other admin routes': same secret, compared in
constant time, 404 while it is unset or under 32 characters, 401 for a wrong
one. Rate-limited to 120 requests/hour/IP (a 30-second poll).

- **`version`** is `K_REVISION` (the Cloud Run revision) when set, otherwise
  `server/package.json`'s version.
- **`status`** is `down` when the store probe `/health` runs fails, `degraded`
  when any `warning` or `danger` alert is raised, otherwise `ok`.
- **`alerts`**: a failing store, missing `INTENTION_STATE_FILE` in production,
  missing Apple / Play credentials or `INTENTION_WEBHOOK_SECRET`, unverified-
  receipt or test-purchase switches left on in production, and ≥ 20% of LLM
  calls failing upstream over 24h (once there are at least 5).

Metrics — counts only; no subject, transaction id, purchase token or bearer
token is ever in the response:

| Key | Unit / window | From |
|-----|---------------|------|
| `accounts_total` | — | `balance:` records (every account that has ever been credited, including spent-to-zero) |
| `accounts_with_credit` | — | balances > 0 |
| `credit_balance_total` | credits | sum of positive balances, as shown in the app |
| `credit_liability_gbp` | GBP | the same in £ |
| `purchases_apple_24h`, `purchases_google_24h` | 24h | production purchase records by `creditedAt`, each counted once |
| `purchases_apple_30d`, `purchases_google_30d` | 30d | 〃 |
| `purchases_total` | — | every production purchase record |
| `credit_sold_gbp_30d` | GBP, 30d | credit actually granted (net of commission and skim) |
| `sandbox_purchases_30d` | 30d | sandbox / App Review purchases, kept out of the counts above |
| `refunds_30d` | 30d | records by `refundedAt` |
| `revoked_accounts_total` | — | subjects whose token version is above 0 (refund or admin revoke) |
| `chat_requests_24h` | 24h | successful coach calls |
| `chat_active_accounts_24h` | 24h | distinct accounts among them |
| `chat_input_tokens_24h`, `chat_output_tokens_24h` | tokens, 24h | LLM usage (input includes cache reads/writes) |
| `chat_upstream_errors_24h` | 24h | coach calls the LLM provider failed |

The store metrics come from one pass over the in-process Map (FileStore only
mirrors it to disk), memoised for a minute — a memory walk with no I/O, cheaper
than any single ledger write. They are omitted when the store probe fails. The
`chat_*` counters live in memory (`src/stats.js`): per instance, reset on
restart, so with more than one instance each answers for itself. There is no
"last seen" per account in the ledger, so the only activity measure is
`chat_active_accounts_24h`.

## Tests

Run from the repo root (`npm test`); the suites are `tests/server.test.js` and
`tests/server-hardening.test.js`. Store verification is injected, so the tests
need neither network access nor credentials. Apple's signature walk is
exercised against locally minted StoreKit-shaped chains — pinned in the test
so every check after the root pin can be broken one at a time — and against a
self-signed chain, which it must reject.

## Deploying

**Production is not deployed by CI.** Releases ship the apps only; the server
goes out by hand. It runs on Cloud Run as `intention-backend` in
`europe-west1`, project `intention-app-mis`, behind
`api.intention.maybeitssoftware.co.uk`. Secrets come from Secret Manager in the
same project and carry over between deploys. From the repo root:

```sh
gcloud run deploy intention-backend --project intention-app-mis \
  --region europe-west1 --source server
```

Roll back with `gcloud run services update-traffic intention-backend
--project intention-app-mis --region europe-west1 --to-revisions=REVISION=100`.

Any Node host works. Point the apps at it by setting the `backendUrl` key in
extension storage, or by changing `DEFAULT_INTENTION_BACKEND_URL` in
`shared/providers.js` (then `scripts/sync.sh`). Terminate TLS in front of it —
the entitlement token is a bearer credential.
