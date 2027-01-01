# Intention — DevOps & Storefront Deployment Guide

This guide details how to automate builds and set up continuous deployment (CD) pipelines to publish **Intention** straight to the extension storefronts (Chrome, Firefox, Safari) and mobile app stores (Android, iOS).

---

## 📦 Build Pipeline & Artifacts

All builds are driven by the `./build.sh` script, which automates preflight verification, testing, cross-platform syncing, and packaging.

| Command | Targets Built / Synced | Artifact Outputs |
| :--- | :--- | :--- |
| `./build.sh` | Chrome Zip + Firefox Zip + Android Sync | `build/intention-chrome-v{VERSION}.zip`<br>`build/intention-firefox-v{VERSION}.zip` |
| `./build.sh --android` | Android Assets Sync | Syncs shared HTML/CSS/JS code to Android assets folder |
| `./build.sh --safari` | Safari wrapper app | Compiles Safari macOS App to `build/` |
| `./build.sh --all` | Chrome + Firefox + Safari + Android | All zips, Safari app build, and Android asset sync |

---

## 🚀 Storefront Automation Setup

### 1. Google Chrome Web Store

Updates to the Chrome Web Store are automated via the release workflow using the Google Web Store API.

#### Pre-requisites
1. **Initial Upload:** You must upload the extension zip manually to the [Chrome Developer Dashboard](https://developer.chrome.com/docs/webstore/developer-dashboard/) at least once to create the extension ID.
2. **Enable Web Store API:** Go to the [Google Cloud Console](https://console.cloud.google.com/), create a project, search for **Chrome Web Store API**, and enable it.
3. **Generate OAuth Credentials:**
   - Go to APIs & Services → Credentials.
   - Create an OAuth Client ID (Application type: Desktop App).
   - Record the Client ID and Client Secret.
4. **Get Refresh Token:** Retrieve the OAuth Refresh Token using Google's OAuth playground or curl, authorizing it for scope `https://www.googleapis.com/auth/chromewebstore`.

#### GitHub Repository Secrets
Add these secrets to the `release` environment under **Settings → Environments → release** (every publish job runs in it):

*   `CHROME_EXTENSION_ID`: The unique ID of your Chrome Web Store listing.
*   `CHROME_CLIENT_ID`: Your Google Developer OAuth Client ID.
*   `CHROME_CLIENT_SECRET`: Your Google Developer OAuth Client Secret.
*   `CHROME_REFRESH_TOKEN`: The authorized OAuth Refresh Token.

Releases are started by hand (Actions → Automated Release → Run workflow); merging to `main` releases nothing. Storefront publishing then runs when that workflow completes successfully (`workflow_run`, not the tag push itself), and publishes the commit that release tagged. A missing secret fails the run.

---

### 2. Firefox Add-ons (AMO)

Updates to Firefox Add-ons are automated via the release workflow using Mozilla's signing API.

#### Pre-requisites
1. **Initial Upload:** Upload the extension manually to the [Firefox Add-on Developer Hub](https://addons.mozilla.org/developers/) to establish the extension GUID (`intention@maybeitsadam`).
2. **Generate Credentials:**
   - Go to your profile settings → API Keys on the AMO Developer Hub.
   - Generate your credentials: **JWT Issuer** and **JWT Secret**.

#### GitHub Repository Secrets
Add these secrets to the `release` environment (**Settings → Environments → release**):

*   `AMO_JWT_ISSUER`: Your AMO JWT Issuer key.
*   `AMO_JWT_SECRET`: Your AMO JWT Secret token.

Releases are started by hand (Actions → Automated Release → Run workflow); merging to `main` releases nothing. Storefront publishing then runs when that workflow completes successfully (`workflow_run`, not the tag push itself), and publishes the commit that release tagged. A missing secret fails the run.

---

### 3. Apple App Store (macOS & iOS Safari Wrapper)

The Safari web extension is wrapped in a native Xcode project under `Intention Apple/` (targets: App + Extension for both iOS and macOS, plus four iOS-only extensions — Monitor, Shield, Shield Action, Report). App Store Connect app ID: `6791299221`. Team: `6NQNU5YSC2`.

#### Building Locally (unsigned)
Run:
```bash
./build.sh --safari
```
This runs the preflight check, converts assets, runs `xcodebuild`, and copies `Intention Safari.app` into the `build/` folder. Plain local build only — no distribution signing, no upload.

#### App Store Connect Automation (Fastlane + match)

Uploads are automated end-to-end from the CLI via [Fastlane](https://fastlane.tools/) + [match](https://docs.fastlane.tools/actions/match/) — the same pattern the open-parliament repo uses. No Xcode GUI is needed for signing or upload.

Lanes live in `Intention Apple/fastlane/Fastfile`:
```bash
cd "Intention Apple"
bundle exec fastlane ios beta   # archive -> Intention.ipa -> upload to App Store Connect
bundle exec fastlane mac beta   # archive -> Intention.pkg -> upload to App Store Connect
```

Each lane:
1. Runs `match` (type `appstore`) to fetch/create the App Store distribution provisioning profiles for that platform's bundle IDs, pulling the encrypted cert/profile bundle from the shared `MaybeItsSoftware/match-certs` git repo — the same repo and team distribution certificate other maybeitssoftware apps use; `match` only needs to create new *profiles* per app, not a new cert.
2. Switches the relevant Xcode targets to manual signing pointed at whatever profile `match` just resolved (never a hardcoded name — profile names differ by platform; macOS profiles get a `" macos"` suffix to disambiguate from the iOS profile sharing the same bundle ID).
3. Archives and exports (`build_app`), producing a signed `.ipa` (iOS) or `.pkg` (macOS) under `build/ios/` or `build/macos/`.
4. Uploads the binary to App Store Connect via `upload_to_testflight`, authenticated with an App Store Connect API key — no Apple ID/2FA prompts.

**Secrets** — stored in the repo root `.env` (the Fastfile loads it explicitly via `Dotenv.load`, since Fastlane's built-in dotenv support only checks `fastlane/.env`):

| Variable | How to get it |
|---|---|
| `ASC_KEY_ID` / `ASC_ISSUER_ID` / `ASC_KEY_CONTENT` | Create an App Store Connect API key at **Users and Access → Integrations → App Store Connect API**, role **App Manager** or **Admin** (needed for both provisioning-profile management and uploads). `ASC_KEY_CONTENT` is the base64 of the downloaded `.p8`: `base64 -i AuthKey_XXXX.p8`. |
| `MATCH_PASSWORD` | Passphrase that decrypts the shared `match-certs` repo. |
| `TEAM_ID` | Optional — defaults to `6NQNU5YSC2` in the Fastfile. |

You also need SSH access to `git@github.com:MaybeItsSoftware/match-certs.git` (same deploy key/identity used for open-parliament) so `match` can push newly created profiles.

Both lanes work identically locally (secrets from `.env`) and in CI (secrets from GitHub Actions). In CI, `setup_ci` (called at the top of each lane) forces `match` into `readonly` mode automatically, so a stray/compromised CI run can never create or revoke certs/profiles — only a local run can do that.

#### CI: `publish-apple.yml`

Runs both lanes on a macOS GitHub Actions runner (`macos-15`), triggered the same way as Chrome/Firefox/Android (`workflow_run` off `auto-release.yml`, plus manual `workflow_dispatch`). Needs these secrets in the **`release` environment** (**Settings → Environments → release**) — same names/values as the `.env` vars above, plus one more for git access:

| Secret | Purpose |
|---|---|
| `ASC_KEY_ID` / `ASC_ISSUER_ID` / `ASC_KEY_CONTENT` | App Store Connect API key (see table above) |
| `MATCH_PASSWORD` | Decrypts the `match-certs` repo |
| `MATCH_GIT_SSH_KEY` | SSH private key (deploy key) with access to `MaybeItsSoftware/match-certs`, loaded via `webfactory/ssh-agent` |

Fails the run if any secret is missing (lenient only on a manual run with `allow_missing_secrets` ticked) — same pattern as the other three publish workflows. A manual run asks for the release tag (`vX.Y.Z`) to publish and never publishes a branch.

**Gotchas already worked out** (so nobody has to re-discover them):
- Fastlane's `platform` block must be named `:mac`, not `:macos` — pass `platform: "macos"` as a string param to `match`/`build_app` instead.
- macOS App Store export (a `.pkg`) needs a separate **Mac Installer Distribution** certificate beyond the Apple Distribution app-signing cert — fetched via `match(..., additional_cert_types: ["mac_installer_distribution"])`.
- Every scheme built via CLI must be *shared* (`Intention Safari.xcodeproj/xcshareddata/xcschemes/*.xcscheme`, committed to git) — `fastlane`/`gym` can't see per-user local-only schemes. `Intention Safari (macOS)` wasn't originally shared; it is now.
- The macOS target's Info.plist needs `LSApplicationCategoryType` set (`INFOPLIST_KEY_LSApplicationCategoryType` build setting, currently `"public.app-category.productivity"`) or Apple's validator rejects the upload with a 409.

---

### 4. Google Play Store (Android App Wrapper)

The Android app version is in `Intention Android/`. It wraps the options and coaching HTML files inside Kotlin WebViews, communicating via a custom Javascript bridge (`android-bridge.js`) and intercepts app launches using a native **Accessibility Service**.

#### Building & Asset Syncing
To build the Android App, the extension assets must first be synced:
```bash
./build.sh --android
```
This copies the HTML/CSS/JS files to `Intention Android/app/src/main/assets/`.

#### Build APK / Release Bundle (AAB)
You can build the app using Android Studio or command-line Gradle:
```bash
cd "Intention Android"
./gradlew assembleRelease # Compiles APK
./gradlew bundleRelease   # Compiles App Bundle (AAB) for Play Store
```

#### Play Store Signing & Publishing
To automate Play Store submissions:
1. **Create Upload Keystore:** Generate a signing key using keytool or Android Studio.
2. **Store Keystore in Secrets:** Base64 encode your `.jks` or `.keystore` file and store it in the `release` environment as `ANDROID_KEYSTORE_BASE64`, alongside key aliases and passwords (`ANDROID_KEY_ALIAS`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_PASSWORD`).
3. **Configure Fastlane Supply:** 
   Initialize Fastlane in the Android project to automatically upload build artifacts (AAB) to Google Play tracks (Internal, Alpha, Beta, Production).
   - Generate a Service Account JSON key from your Google Play Console / Google Cloud Console.
   - Save the key file content as `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` in the `release` environment.

---

## 🛠 CI/CD Pipeline Structure

```mermaid
graph TD
    A[Git Push / PR / Merge to main] --> B{Branch / Trigger}
    B -- PR or Push to main --> C[CI Workflow]
    M[Manual: Run workflow] --> D[Automated Release Workflow]
    D -- workflow_run completed --> E[Store Publish Workflows]
    
    subgraph CI Workflow
        C --> C1[npm ci]
        C1 --> C2[ESLint + Vitest with coverage]
        C2 --> C3[Validate manifests, JS syntax, web-ext lint]
        C3 --> C4[Platform files + cross-platform sync]
        C --> C5[Smoke tests - Chromium]
        C --> C6[Android unit tests + debug/release builds]
        C --> C7[Apple macOS + iOS compiles]
    end
    
    subgraph Automated Release Workflow
        D --> D0[main still at the CI-tested commit?]
        D0 --> D1[npm ci]
        D1 --> D2[semantic-release]
        D2 --> D3[bump-version.sh & build.sh]
        D3 --> D4[Create GitHub Release & Upload Zips]
    end

    subgraph Store Publish Workflows
        E --> E1[publish-chrome.yml]
        E --> E2[publish-firefox.yml]
        E --> E3[publish-android.yml]
        E --> E4[publish-apple.yml]
    end
```

---

## 🔒 Critical Rules for DevOps / Engineers

1. **Never Edit Platform Copies of Shared Files:**
   `shared/` is the single source of truth; its files must remain byte-identical across the platform directories (Chrome, Firefox, Safari wrapper, Android assets), and CI/CD validation fails if they drift. Edit `shared/`, then run `npm run sync` (or `./build.sh`, which includes it) to propagate to all four platforms.
2. **Never Commit Secrets:**
   Ensure `env.txt` and developer configuration files are kept in `.gitignore`. Store all release credentials and signing certificates as secrets of the `release` GitHub environment, which only the publish jobs can read.
