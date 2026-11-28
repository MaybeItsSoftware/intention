# Deployment Guide

How to ship Intention to the Chrome Web Store, Firefox Add-ons (AMO), the Apple App Store (Safari, macOS + iOS), and Google Play (Android). For local unpacked/temporary installs, see the [README](README.md#installation) instead — this doc is about store submission.

Coaching access is sold through In-App Purchase as a repurchasable credit top-up (not a subscription), so two things now have to be live before the mobile builds are submitted: the store products (below) and the [backend](server/README.md) that verifies them. See [In-App Purchase setup](#in-app-purchase-setup) for both.

## One-time setup per store

| Store | Account | Cost | Where |
|---|---|---|---|
| Chrome Web Store | Google account | $5 one-time | [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) |
| Firefox Add-ons (AMO) | Firefox account | Free | [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) |
| Apple App Store | Apple Developer Program | $99/year | [developer.apple.com](https://developer.apple.com/programs/) |
| Google Play | Google Play Console account | $25 one-time | [play.google.com/console](https://play.google.com/console) |

Do these once, before the first submission of each platform.

## Release flow

1. **Commit changes using Conventional Commits**: To enable auto-versioning, commit messages must follow the Conventional Commits syntax (e.g., `feat: login screen`, `fix: cookie parser`, or `feat!: remove legacy API` for breaking changes).
2. **Merge/Push to `main`**: Pushing or merging code into the `main` branch runs `ci.yml` (lint, unit tests, smoke tests, platform-file and sync checks, Android and Apple builds). When that CI run passes, it triggers the [auto-release.yml](file:///.github/workflows/auto-release.yml) workflow (`workflow_run`). A red CI run never releases.
3. **Automated Release**: Only if `main` still points at the commit that CI run tested (otherwise the newer commit's CI run releases instead), the CI runner:
   - Evaluates Conventional Commits since the last release tag.
   - Bumps the version using SemVer rules.
   - Updates files using `scripts/bump-version.sh`.
   - Compiles and packages Chrome/Firefox extensions.
   - Tags the commit and creates a GitHub Release with build zips and `CHANGELOG.md`.
4. **Publishing to Stores**: Successful completion of the `Automated Release` workflow triggers the store publishing workflows via `workflow_run` (pushing a tag by hand does **not** trigger them):
   - **`publish-chrome.yml`** — uploads a draft build to the Chrome Web Store, *if* the secrets below are configured. This only primes the new version in the dashboard; it does **not** submit it for review — do that manually in the Developer Dashboard when ready.
   - **`publish-firefox.yml`** — **held**: posts a notice instead of publishing. Run it by hand with the tag to make the release public on AMO once it has passed internal testing.
   - **`publish-android.yml`** — publishes a Google Play internal release, *if* configured.
   - **`publish-apple.yml`** — uploads signed iOS + macOS builds to App Store Connect, *if* configured. Like Chrome, this only primes the build — it does not attach it to a version or submit for review; do that manually when ready.
   
   Each one publishes exactly the commit the release tagged, not whatever `main` holds by the time it runs. If its secrets are missing, the workflow **fails** (a red run, naming the missing secrets) rather than reporting success after publishing nothing. Store credentials live in the `release` GitHub environment (see [GitHub settings](#github-settings) below).

   You can run any store workflow by hand from the Actions tab to re-publish an existing release: it asks for the release tag (`vX.Y.Z`) and checks that tag out. It will not publish a branch. Tick `allow_missing_secrets` for a deliberate dry run without credentials.

   > [!NOTE]
   > **Automated Store Publishing:**
   > The storefront publishing workflows (`publish-chrome.yml`, `publish-firefox.yml`, `publish-android.yml`, `publish-apple.yml`) are configured to trigger automatically on the successful completion of the `Automated Release` workflow (`workflow_run`).
   > Because of this, they execute fully automatically on every new version release without requiring you to configure any Personal Access Tokens (PATs) or repository release secrets.
5. Safari/App Store publishes the same way, via `publish-apple.yml` — uploads only, never submits for review. See [Safari / App Store](#safari--app-store-macos--ios) below.

## Chrome Web Store: automated publishing

`publish-chrome.yml` needs these secrets in the `release` environment (**Settings → Environments → release**):

| Secret | How to get it |
|---|---|
| `CHROME_EXTENSION_ID` | Create/upload the extension once by hand in the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) to get an ID, or read it from the dashboard URL after first manual upload. |
| `CHROME_CLIENT_ID` / `CHROME_CLIENT_SECRET` | Create an OAuth 2.0 Client ID (type "Desktop app") in [Google Cloud Console](https://console.cloud.google.com/apis/credentials), with the Chrome Web Store API enabled on that project. |
| `CHROME_REFRESH_TOKEN` | Generate once via the OAuth consent flow using the client ID/secret above and scope `https://www.googleapis.com/auth/chromewebstore` (see the [chrome-extension-upload README](https://github.com/mnao305/chrome-extension-upload) for the exact `curl`/browser flow). |

The very first submission must be done manually (upload a zip from `./build.sh`'s `build/` output, fill in the store listing, submit for review) — Google requires the extension to exist before the API can update it. After that, `publish-chrome.yml` uploads every subsequent version as a draft automatically, but you still need to go to the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) and click **Submit for review** yourself — the workflow never does that step.

## Firefox Add-ons (AMO): automated publishing

`publish-firefox.yml` needs:

| Secret | How to get it |
|---|---|
| `AMO_JWT_ISSUER` | From [addons.mozilla.org/developers/addon/api/key](https://addons.mozilla.org/developers/addon/api/key/) — "JWT issuer". |
| `AMO_JWT_SECRET` | Same page — "JWT secret". |

Unlike Chrome, `web-ext sign --channel=listed` can handle the *first* submission too — no manual upload needed first. Run `npm run lint:firefox` locally before tagging to catch AMO validation issues early (CI runs this on every push as well).

## Safari / App Store (macOS + iOS)

**One-time setup:** create the app record manually in [App Store Connect](https://appstoreconnect.apple.com) (My Apps → +) — Apple requires this before any API/CLI upload can target it, same as Chrome/Play. Already done for Intention (app ID `6791299221`, team `6NQNU5YSC2`). If forking under a different bundle identifier, also set your own Team under **Signing & Capabilities** for all targets in `Intention Apple/Intention Safari.xcodeproj` — the bundle identifiers are set to `uk.co.maybeitssoftware.intention...` (Xcode → target → General → Bundle Identifier). `scripts/bump-version.sh` keeps `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` in sync on every release; it doesn't touch bundle identifiers or signing.

**Every release after that** is CLI-automated via Fastlane + [match](https://docs.fastlane.tools/actions/match/) — no Xcode GUI needed for signing or upload — and runs automatically via `publish-apple.yml` when the `Automated Release` workflow completes, same as Chrome/Firefox/Android. To run it locally instead:

```bash
cd "Intention Apple"
bundle exec fastlane ios beta   # archive -> build/ios/Intention.ipa   -> upload to App Store Connect
bundle exec fastlane mac beta   # archive -> build/macos/Intention.pkg -> upload to App Store Connect
```

`publish-apple.yml` needs these secrets in the `release` environment (**Settings → Environments → release**); local runs read the same variable names from the repo root `.env` instead. See [DEVOPS.md](DEVOPS.md#3-apple-app-store-macos--ios-safari-wrapper) for exactly how to get them and what each lane does under the hood:

| Secret | Purpose |
|---|---|
| `ASC_KEY_ID` / `ASC_ISSUER_ID` / `ASC_KEY_CONTENT` | App Store Connect API key — auth for both provisioning (`match`) and the upload |
| `MATCH_PASSWORD` | Decrypts the shared `MaybeItsSoftware/match-certs` cert/profile repo (same repo other maybeitssoftware apps use) |
| `MATCH_GIT_SSH_KEY` | SSH deploy key with access to `match-certs` — CI-only; a local run uses your own SSH identity instead |

If secrets are missing, `publish-apple.yml` fails the run (lenient only for a manual run with `allow_missing_secrets`), like the other store workflows. On CI, `match` runs in `readonly` mode automatically (via `setup_ci`) so a workflow run can never create or revoke certs/profiles — only a local run can do that, the first time a new bundle ID needs a profile.

After a successful upload, the build takes a few minutes to finish processing in App Store Connect before you can attach it to a version and submit for review — that part stays manual at [App Store Connect](https://appstoreconnect.apple.com).

To regenerate the Xcode wrapper from the latest Chrome sources after a big change: `xcrun safari-web-extension-converter "./Intention Chrome" --project-location . --app-name "Intention Safari"`, then re-apply Team/bundle ID settings and re-share (**Product → Scheme → Manage Schemes → Shared**) any schemes Fastlane needs to see.

## Google Play: automated publishing

`publish-android.yml` builds a signed `.aab` in CI and pushes it to the **internal** track (change the `track:` input in the workflow to `alpha`, `beta`, or `production` once you're past internal testing). It needs these secrets in the `release` environment:

| Secret | How to get it |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `base64 -i "Intention Android/keystore/upload-keystore.jks" \| pbcopy` — base64-encode your upload keystore. Never commit the raw `.jks` (already gitignored). |
| `ANDROID_KEYSTORE_PASSWORD` | The store password from your local `keystore.properties`. |
| `ANDROID_KEY_ALIAS` | The key alias from `keystore.properties` (`intention-upload`). |
| `ANDROID_KEY_PASSWORD` | The key password from `keystore.properties`. |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Create a service account in [Google Cloud Console](https://console.cloud.google.com/iam-admin/serviceaccounts) for the same project linked to your Play Console, grant it access under **Play Console → Users and permissions** with "Release to production, exclude devices, and use Play App Signing" permission, then paste the full JSON key as the secret value. |

The very first release to Google Play must be created manually (upload the `.aab` from `./gradlew bundleRelease`'s output, fill in the store listing, complete the content rating and data safety forms, submit for review) — Play Console requires the app to exist and pass initial review before the API can push subsequent builds. After that, `publish-android.yml` handles every later version.

To build the signed bundle locally without CI: `cd "Intention Android" && ./gradlew bundleRelease` — output lands at `app/build/outputs/bundle/release/app-release.aab`, signed via the local `keystore.properties`.

## In-App Purchase setup

Intention was rejected under **Guideline 3.1.1** for unlocking its core feature with a user-supplied API key. The fix is structural: access to the coach is sold through Apple/Google, the provider key lives on Intention's backend, and the custom-key field is an unadvertised developer override in Settings → Advanced. All three parts have to be in place at submission.

### 1. Deploy the backend

`server/` verifies receipts and proxies coaching calls. Deploy it anywhere that runs Node 20+, behind TLS, then set:

- `INTENTION_TOKEN_SECRET` — `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
- `INTENTION_LLM_API_KEY` — Intention's own provider key
- `INTENTION_STATE_FILE` — path to the durable state file holding balances and
  purchase-idempotency records, e.g. `/data/intention-state.json` on a mounted
  volume (on Railway: attach a Volume to the service and point this at it).
  Without it the server runs in-memory and a restart wipes paid credit and
  re-arms every store receipt for re-crediting.
- the Apple and Google credentials in the tables below

The three top-up tiers (£1/£2/£5), the per-model LLM pricing table, and the USD→GBP rate/margin multiplier all live in `server/src/config.js` — the defaults there match the product IDs set up below and are fine to leave as-is; override via `INTENTION_TOPUPS`/`INTENTION_USD_TO_GBP_RATE`/`INTENTION_MARGIN_MULTIPLIER` only if the product IDs or pricing actually need to differ from the defaults.

Point the clients at it by editing `DEFAULT_INTENTION_BACKEND_URL` in `shared/providers.js` and running `scripts/sync.sh`. Full reference: [`server/README.md`](server/README.md).

### 2. App Store Connect (iOS + macOS)

1. **My Apps → Intention → Features → In-App Purchases** (not Monetization → Subscriptions — coaching credit is a **Consumable**, not a subscription). Create three:
   - `uk.co.maybeitssoftware.intention.coach.credit1` (£1)
   - `uk.co.maybeitssoftware.intention.coach.credit2` (£2)
   - `uk.co.maybeitssoftware.intention.coach.credit5` (£5)

   The IDs must match `IntentionProduct` in `Intention Apple/Shared (App)/IntentionStore.swift` and the `appleProductId` values in `server/src/config.js`'s `topUps` table. Each needs a localized display name, description, price, and a review screenshot, and must reach **Ready to Submit** — an IAP still in "Missing Metadata" won't load in the app, and review will see an empty paywall.
2. **Users and Access → Integrations → In-App Purchase → generate a key.** Its Issuer ID, Key ID, and `.p8` become `APPLE_ISSUER_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`. No environment switch is needed: the server looks a transaction up in production and falls back to sandbox, so a sandbox Apple Account works against a production deployment. `APPLE_ENVIRONMENT=sandbox` only reverses which is tried first, saving a round trip on a dev/staging box.
3. **Attach the IAPs to the version** being submitted (App Store Connect asks for this on the version page — first submissions review the app and its IAPs together).
4. **App Groups.** Coaching credit is bought in the app but the coach also runs inside the Safari extension, so the entitlement crosses via the App Group. Enable **App Groups** under Signing & Capabilities on all four targets (iOS App, iOS Extension, macOS App, macOS Extension) with the same group as `AppGroupConfig.identifier`. macOS groups need the Team ID prefix (`6NQNU5YSC2.group.uk.co.maybeitssoftware.intention`); without it the Mac extension will never see the balance.

Local testing needs no App Store Connect round-trip: `Intention Apple/Shared (App)/Intention.storekit` is wired into both shared schemes, so Debug runs against local StoreKit products.

### 3. Google Play

1. **Monetize → Products → In-app products** (not Subscriptions): create three one-time managed products:
   - `intention_coach_credit_1` (£1)
   - `intention_coach_credit_2` (£2)
   - `intention_coach_credit_5` (£5)

   These must match the `PRODUCT_CREDIT_1`/`_2`/`_5` constants in `BillingManager.kt` and the `googleProductId` values in `server/src/config.js`'s `topUps` table.
2. Reuse the `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` service account (see the Play section above) for the backend's `GOOGLE_CLIENT_EMAIL` / `GOOGLE_PRIVATE_KEY`, but grant the *backend's* verification calls a **separate, read-only** service account scoped to only "View financial data" on this app — not the release-capable account CI uses to publish. A live, internet-facing server shouldn't hold a key that can also push production releases.
3. Top-ups only become purchasable once a build containing the Billing library has been through a release track, so push an internal-track build before testing the paywall.

### 4. What review sees

- A fresh install can buy coaching credit and use the coach without ever meeting an API key field: onboarding's last step is the purchase, and it lists Apple's/Google's own products.
- **Restore purchases** is on the paywall — for a consumable this recovers a purchase that was bought but never durably credited (app killed or offline at the time), not an ongoing plan. There is no "Manage subscription" — nothing recurs, so nothing needs cancelling.
- No link out of the app to a website, and no mention of any external LLM provider, appears anywhere in onboarding, the paywall, or marketing copy.
- The custom-key field lives at Settings → Advanced → Custom API key, is not referenced anywhere else, and is labelled as a developer option. If review asks about it: it points the app at the reviewer's own LLM account and sells nothing.

### 5. Refund Webhooks & Automatic Credit Clawback

Refund webhooks are implemented on the backend to automatically claw back coaching credit if a refund is issued after purchase:

- **Apple (App Store Server Notifications V2)**:
  1. In **App Store Connect → General → App Information → Server-to-Server Notifications**:
  2. Set Production and Sandbox Server URLs to `https://your-backend-domain.com/v1/webhooks/apple`.
  3. Select **Version 2 Notifications**. Apple will send signed JWS payloads (`signedPayload`) for `REFUND` or `REVOKE` events, which the backend verifies and deducts from the user's balance.

- **Google (Real-Time Developer Notifications / RTDN)**:
  1. In **Google Cloud Console**, create a Pub/Sub topic and a **Push Subscription** targeting `https://your-backend-domain.com/v1/webhooks/google` (optionally set `INTENTION_WEBHOOK_SECRET` environment variable and append `?token=YOUR_SECRET` to the webhook URL).
  2. In **Google Play Console → Monetize → Financial setup → Real-time developer notifications**, enter your Pub/Sub topic name and test the connection.
  3. Cancellations/voided purchases automatically trigger credit deduction and mark the order as refunded.

## Store listing checklist (first submission, all stores)

- **Privacy policy URL** — link to [`PRIVACY.md`](PRIVACY.md) (raw GitHub URL or hosted via GitHub Pages). Required by Chrome Web Store and AMO because of the `<all_urls>` host permission and third-party LLM calls, and by Apple/Google because a purchase sends conversations to Intention's backend.
- **IAP disclosures**: title and price of each top-up, plus links to the Terms of Use (Apple accepts the standard EULA) and the privacy policy. The old subscription-specific disclosures (renewal terms, cancellation instructions) don't apply — a consumable top-up has no recurring term to disclose.
- **Permission justification** (Chrome Web Store asks for this explicitly in the listing form):
  - `<all_urls>` / host permissions — needed to detect and overlay any domain the user adds to their own blocklist; the extension has no fixed list of sites.
  - `tabs` — needed to detect which tab/URL is active and pause it.
  - `scripting` — needed to inject the coaching overlay.
  - `declarativeNetRequest` — redirects the top-level navigation to `coaching.html` when a blocked domain loads, and grants a temporary per-tab allow rule while a coaching session is active.
  - `storage`, `alarms` — local persistence and the grant-countdown timer.
- **Icons** — already present (`icon16/32/48/128.png` per platform). Chrome Web Store also wants a 128×128 store icon (use `icon128.png`).
- **Screenshots and graphics** — generated assets and commands are documented in [store-assets/README.md](store-assets/README.md). Apple iPhone, iPad and Mac images, Google Play phone images and feature graphic, and Chrome/Firefox browser images are all checked in. The three App Store purchase review screenshots are generated separately from the live paywall.
- **Listing copy** — Google Play copy is in `Intention Android/fastlane/metadata/android/en-US/`; Apple, Chrome and Firefox drafts are in `store-assets/listings/`. Category: "Productivity".

### Google Play codes for coaching credit

In Play Console, select Intention → **Monetise with Play → Promo codes → Create promo code**. Choose an in-app/one-time product promotion, then select the active credit product: `intention1pound`, `intention2pound`, or `intention5pound`. Set the dates and code count, enable the promotion, create it, and download its CSV. These codes grant a credit top-up; a paid-app promotion only grants installation. Existing app codes cannot be converted to product codes. See [Google's promotion instructions](https://support.google.com/googleplay/android-developer/answer/6321495).

## Known lint warnings

`web-ext lint` currently reports `UNSAFE_VAR_ASSIGNMENT` warnings (innerHTML usage in `content.js`, `coaching.js`, `options.js`). These are warnings, not errors — they don't block AMO submission — but are worth revisiting separately if you want a cleaner lint pass.

## CI/CD summary

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | push/PR to `main` | ESLint, unit tests with coverage, manifest/version validation, JS syntax, `web-ext lint`, platform-file and cross-platform sync checks, Chromium smoke tests, Android unit tests + debug and release (R8) builds, Apple macOS + iOS compiles |
| `auto-release.yml` | `CI` passing on a push to `main` (or manual, which requires a passing CI run for `main`'s current commit) | Calculates next version, bumps versions, zips Chrome + Firefox, tags the commit, and creates a GitHub Release |
| `publish-chrome.yml` | `Automated Release` completion (or manual, for a given `vX.Y.Z` tag) | Uploads a draft of the released commit to the Chrome Web Store (not submitted for review). **Fails** if secrets are missing |
| `publish-firefox.yml` | Manual, for a given `vX.Y.Z` tag (`gh workflow run publish-firefox.yml -f tag=vX.Y.Z`). On `Automated Release` completion it only posts a notice that the release is held | Submits the released commit to AMO (listed, so public). Held on automatic releases because AMO is the one store that goes straight to the public; promote once the build has passed internal testing. **Fails** if secrets are missing |
| `publish-android.yml` | `Automated Release` completion (or manual, for a given `vX.Y.Z` tag) | Publishes the released commit as a Google Play internal release. **Fails** if secrets are missing |
| `publish-apple.yml` | `Automated Release` completion (or manual, for a given `vX.Y.Z` tag) | Builds + uploads signed iOS/macOS binaries of the released commit to App Store Connect via Fastlane + match (not submitted for review). **Fails** if secrets are missing |

Every store workflow is lenient about missing secrets only on a manual run with `allow_missing_secrets` ticked, so a dead release channel cannot look healthy. Third-party actions are pinned to commit SHAs (with the version in a trailing comment); bump them deliberately, resolving the new tag's SHA with `gh api repos/OWNER/REPO/git/ref/tags/TAG`.

### GitHub settings

These live in the repository settings, not in the workflows, so they are listed here:

- **Branch protection on `main`** — require these status checks before merging: `Lint, test and validate`, `Smoke tests (Chromium)`, `Android compiles`, `Apple compiles`. Releases are already gated on CI passing; this stops a red commit landing on `main` in the first place.
- **`release` environment** (Settings → Environments) — every publish job runs in it, so the store credentials belong there rather than in repository secrets: `CHROME_EXTENSION_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN`, `AMO_JWT_ISSUER`, `AMO_JWT_SECRET`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_CONTENT`, `MATCH_PASSWORD`, `MATCH_GIT_SSH_KEY`. Restrict its deployment branches to `main` and tags matching `v*`. `RELEASE_TOKEN` stays a repository secret: `auto-release.yml` uses it and is not a publish job.
