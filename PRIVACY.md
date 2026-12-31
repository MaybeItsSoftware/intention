# Privacy Policy — Intention

_Last updated: 2026-12-30_

_Published at <https://maybeitssoftware.co.uk/intention/privacy> — that URL is what the App Store and Google Play listings point at, so this file is the source of it and any change here is a change to the published policy._

**Intention** is available as a browser extension (Chrome, Firefox, Safari) and as native Android and iOS apps. This policy covers all of them.

There are two ways the coach can run, and they have different data flows:

- **Coaching credit (the default)** — you buy a one-time top-up through the App Store or Google Play, and your conversations go to Intention's own backend, which forwards them to an LLM provider under Intention's key.
- **Custom API key (Settings → Advanced on Apple builds; also offered during setup on Android and in the browser extensions)** — you supply your own provider key, and your device talks to that provider directly. Intention's backend is not involved in your conversations at all.

There is one deliberate exception to that second path, described under "Reporting a coach message" below: if you choose to report something the coach said, that report is sent to Intention no matter which path you are on. It only ever happens because you asked for it.

## What the developer collects

**On the Custom API key path: nothing, unless you make an account or report a message.** No server is contacted for your conversations, and there are no analytics and no crash reports on any path.

**On the coaching-credit path**, the backend receives, for the duration of each request:

- The conversation being sent to the coach, including the short form of your earlier days' conversations that goes with it (see "What is sent" below).
- An entitlement token proving a verified purchase. It identifies your purchase account, not you: it holds a one-way hash of a client-generated account identifier (never your name, email, Apple Account, or Google account — the stores don't share those with us) and the product ID.

Requests are processed and returned; conversations — today's and the earlier days' that travel with them — are not stored, not logged, and not used to train anything. The month of conversation history described below lives only on your device. A running coaching-credit balance (how much of your top-up is left) is stored against that same hashed identifier and decreases as the coach is used; it holds no message content, and it persists so that credit you have paid for survives a server restart.

Like almost any web server, the backend also writes an access log of the requests it receives: a request id, the method, the path (never the query string), the response status, how long it took, and the client IP address. Alongside it the backend logs the few events it has to be able to account for — a coach request's token counts and what it cost, a change to a balance, and the fact that a device asked for a balance it had lost — each against the same one-way hashed identifier described above. None of it contains message content or an entitlement token. It exists to debug outages, to reconcile spend, and to spot abuse.

## The optional account

Intention works without an account. If you sign in (with Apple, Google or a link sent to your email; there are no passwords), it keeps your blocked list and rules the same on your devices. This uses Google Firebase, which Google runs for us as a processor: the synced list is stored in Cloud Firestore in the EU (`europe-west1`), and Firebase Authentication, which holds the sign-in, processes its data in the United States.

**Held for your account:**

- A random account ID, your email address where the sign-in gives one (Apple may give a private relay address or none), and which sign-in you used. Google, as the operator of Firebase Authentication, also records sign-in times and IP addresses.
- The synced copy: blocked websites and Android apps (with their names), each one's limits, schedules, longer allowance, section rules, allowed accounts, channels, playlists and communities, hidden page parts, black-and-white and never-open settings, and these settings: the wait before leaving, the visit length that needs a reason, the wait and the line you write yourself at the gate, the study pass cap, whether Watch with Intention is on, and the coach's personality. The iOS app selection itself stays on the device; only the rule for it is synced.

**Never synced:** usage and screen-time history, conversations with the coach, your reasons, "about you" and study profile, planned events, Focus history, API keys, coaching credit, and anything read from the screen.

The synced copy is readable only by your signed-in account and by us as operator of the database. It is not used for anything else. It is kept until you delete the account. **Settings → Account → Delete account** removes the copy and the sign-in straight away, and leaves the rules on your devices as they are. Signing out stops syncing and also leaves them as they are.

## What Intention stores locally

On your device only — `chrome.storage.local` (or the equivalent Firefox/Safari API) for the browser extensions, Android `SharedPreferences` for the Android app, and `UserDefaults`/App Group storage for the iOS app:

- Your blocklist of domains and/or apps (Android/iOS), their per-item limits, per-weekday blocking schedules, in-page distraction-hiding toggles, black-and-white and never-open settings, trusted channels (handles and legacy YouTube `UC...` channel IDs), and verified YouTube playlist snapshots (the playlist title and verified video IDs captured when you added it).
- Your Focus Mode / Pomodoro presets, active focus timer state, and local focus session history (completed sessions and early-exit reasons).
- Your coaching-credit status (product and the entitlement token above, plus a locally cached copy of your remaining balance), or — if you use the advanced override — your LLM provider choice and the API key you enter.
- Your "about you" context (the profile the coach uses), its edit history, and your structured "Modules & projects" study profile (courses, projects, and optional quiet hours), along with your Planned Events (title, time window, and target sites or apps) and automatic YouTube check preferences.
- Daily/weekly/all-time usage statistics per blocked domain or app (minutes spent — separated into distraction time, purposeful study time, and planned leisure time — grants given, reasons given). Only distraction time counts against your daily limits and streak.
- Your conversations with the coach at each blocked site or app, one per site per day, kept for 30 days and then deleted automatically. You can read them back, and delete them all at any time, under Settings → Coach → Conversations. (The conversations you have about loosening a setting, and with the coach about your "about you" context, are not kept: each is deleted when you close it.)
- A visit count for the sites on the extension's built-in suggestion list, used only to put the ones you actually open at the top of that list. It is limited to that fixed list of well-known distracting sites — a site you visit that isn't on it is never counted or written down — and it is not sent anywhere, including to the native app on Apple platforms.
- The wait you set at the gate and the line you write to yourself there. The line is only ever shown back to you: it is not sent to the coach. Both are shared with the native app through the App Group on Apple platforms, like your blocklist.
- If you set a cool-off in front of removing Intention (Settings → Blocking → Leaving Intention), the length you chose, the date you finished setup, and — only while one is outstanding — the fact that you have asked to remove Intention and when the wait ends. On Apple platforms the cool-off length is shared with the native app through the App Group described below, because the settings screen you change it on lives there; the request and the fifteen-minute quiet period after any leaving conversation are per-device and are not shared or synced anywhere.

Without an account none of this is synced to a developer-controlled server, and nothing is copied between your devices by Intention. With an account, only what "The optional account" lists is synced. While signed in, your device also keeps the sign-in tokens.

If your browser or OS has its own sync feature enabled (browser profile sync, iCloud, etc.), that sync is between your own devices/profiles via your own account with that vendor (Google, Mozilla, Apple), not something Intention initiates.

On Apple platforms, the native app and its Safari Web Extension share this data (including the coaching-credit entitlement and any API key) with each other on-device via an App Group — this is local interprocess storage between the developer's own app and its own extension, not a network transfer.

## App-detection permissions (Android and iOS)

To detect when you open a blocked app, the native apps need OS-level visibility into what's running, in addition to the local storage above:

- **Android** — an Accessibility Service reads nothing until you agree to the Accessibility disclosure in the app (people who set up an earlier version keep blocking and are asked to review and agree the next time they open Intention). Once you agree and the service is on, it watches for foreground-app-changed events and reads five things. First, the **package name** of the app that came to the foreground (e.g. `com.instagram.android`). Second, in a fixed list of supported browsers, the **text of the address bar** — this is how blocking a website works on Android, where Intention has no way to see inside the browser otherwise. It looks up one specific view (the address bar) by its known id in each of those browsers. Third, and **only for an app you have given a section rule to** ("block Reels but not messages"), it reads **which section of that app is on screen**. There is no address inside an app, so the only way to answer that is to look at the screen's own structure: Intention walks the visible view tree of that one app — at most 400 views, at most 12 levels deep — and reads two things off each, the **view's id** (a name the app's developers gave it, like `clips_tab`) and its **accessibility label** (the text a screen reader would announce for it, like "Reels"). It matches those against a fixed list of section names it knows; anything else is ignored and discarded. Fourth, in **Android Settings**, it checks the visible text and view IDs on screen to spot Intention's own App info or Accessibility page, so your coach can talk with you before you switch Intention off; this is checked entirely on the device, is never stored or sent, and never stops you leaving. Fifth, it notices **newly installed apps**, to link an installed app to a site you already block or offer to put a new app behind an intention. Except for the opt-in below, it does not read posts, messages, images, form fields or passwords, and it never takes screenshots.

  **One exception, and only if you turn it on: "Let the coach read what's on screen"** (by ticking the box on the Accessibility disclosure screen, or turning it on later under Settings → Coach). It is off until you turn it on, and nothing is read from the screen while it is off. When it is on, each time the coach opens over a blocked app or blocked website — and at no other time — Intention reads up to 13 lines of visible text on that screen from the same accessibility tree: the main title plus up to twelve further lines, at most about 700 characters in all, which can include titles, posts, comments, messages, and names. It skips text boxes (editable fields and their children) and password fields, reads only what is visible on screen, and does not take screenshots. That text is sent to the coach with your messages in that conversation (to Intention's backend and its LLM provider on the coaching-credit path, or only to your own provider on the Custom API key path). The main title may also be kept on this phone with your pass and sent again at check-in when the pass ends (unless you have turned the setting off). Coach replies may repeat some of that text, and your conversations are kept on this phone for 30 days.

  All of these routine checks are compared against your locally stored blocklist entirely on-device, and none of them is transmitted or written to disk. The one exception is a counter: when Intention repeatedly cannot tell which section is on screen — because the app has been updated and the recogniser is out of date — it records how many times that happened for that app, and when, so it can offer to turn the rule off rather than leaving you with an app that is blocked for a reason you cannot see. That counter holds a number and two dates. It contains nothing about what was on screen and it never leaves your device. Separately, the app requests the `QUERY_ALL_PACKAGES` permission to list your installed apps so you can pick which ones to block — this list is used only to populate that picker and to notice new installs, and never leaves your device.
- **iOS** — app blocking uses Apple's Screen Time APIs (Family Controls / ManagedSettings / DeviceActivity). Your app selection is stored as an opaque token set provided by Apple's API (no bundle identifiers or app names are readable by Intention) and stays entirely on-device and inside Apple's own framework; Intention's shield/monitor extensions never see or transmit which apps you've selected.

## What is sent, and where

When you open a blocked site or app and talk to your coach, Intention sends an HTTPS request containing:

- Your chat messages to the coach.
- Your earlier conversations with the coach from the past 30 days, so it can remember them: that site's or app's first, then other sites and apps, newest first. They are sent in a shortened form with a fixed size limit (about 4,000 characters, roughly 1,000 tokens of AI-provider input): the most recent couple of days as the last few messages, older days as just the words you typed, and the oldest left out once the limit is reached. They are sent with every message you send to the coach, and are read from your device each time — not kept anywhere else.
- Your saved "about you" context and your structured "Modules & projects" study profile.
- Usage stats needed for the coach's judgment: which domain or app you're on (by name, e.g. "Instagram" or "example.com"), minutes spent today/this week/all-time on it, and today's grant count.
- The reasons you gave for earlier visits to that same site or app, so the coach can notice when one keeps coming back: today's and the past week's day by day, and the three months before that grouped by repeats (how many times, first and last date, how those visits ended). Reasons for other sites and apps are not included.
- A short description of the specific thing you were opening, so the coach can talk about it rather than about "a website": the address, the page title, and where one exists a summary — for a YouTube video, its title, channel, channel ID, length, category, playlist title, live status, chapters, and a truncated excerpt of its description; for a thread, its title and forum; for a search, what you typed. Each field is truncated (the address to 500 characters, titles to 200, descriptions/summaries to 400–500).

**Automatic YouTube checking (off by default; offered as an unticked option during setup, and changeable any time under Settings → Coach → Automatic YouTube check):** nothing described here is sent unless you turn it on. When it is on and you open a blocked YouTube video (never Shorts or home feeds) and have AI access configured, Intention automatically sends that video's metadata (the fields listed above) together with your saved modules, projects, and "about you" context to a fast model so lectures and study material can open with a 1-tap study pass. That request goes to Intention's backend (`POST /v1/classify`) and its LLM provider on the coaching-credit path, or directly to your chosen provider on the Custom API key path. It does not send your conversation history, usage history, or cookies. Switching it off under Settings → Coach stops these automatic checks immediately; when you are offline or have no credit/key active, no automatic check is sent and the normal gate applies.

Where that request goes depends on which path you're on:

- **Coaching credit** — to Intention's backend, which forwards it to the LLM provider Intention has contracted (currently OpenAI) under Intention's own key. The provider receives the conversation; it does not receive your entitlement token or any identifier of your account.
- **Custom API key** — **directly from your device to the provider you selected** (Anthropic, OpenAI, Groq, or Google Gemini), authenticated with your key. No part of your conversation passes through Intention's backend, and coaching itself never contacts it on this path — including the automatic coaching-credit requests described below, which check the route and are deliberately not sent while your own key is in use. The exception is deliberate and is yours to trigger: if you hold coaching credit as well, the buttons that are *about* that credit still work and still talk to the backend when you press them. Nothing from your conversations goes with them. Your key is sent in a request header, for every provider including Google Gemini; it is never put in the request address.

Either way, handling by the LLM provider is governed by that provider's privacy policy.

To fill in that description of what you were opening, your device may also make a request **to the site itself** — YouTube's, TikTok's or Reddit's public preview endpoint, or, for YouTube watch pages and other pages, a plain cookie-less fetch of the public page to read its title and public metadata (for YouTube: duration, category, channel ID, chapters, and description excerpt). When you add a verified YouTube playlist in Settings, your device makes one cookie-less fetch to YouTube for that playlist's page to snapshot its video IDs. These requests carry no cookies, so they always see the logged-out version of the page, and they go directly to that site, never to Intention. Page metadata is cached only in memory for the current browsing session and is never written to disk; only playlists you explicitly save are stored locally.

If you have told Intention to always allow particular YouTube channels (by `@handle` or legacy `UC...` channel ID), opening a YouTube video on a blocked YouTube sends that video's address to YouTube's public preview endpoint (and, when a legacy channel ID rule is present and the preview does not include it, a cookie-less fetch of the public watch page), so Intention can tell whose video it is before deciding whether to stop you. It goes only to YouTube, carries no cookies, happens only when you have such a list, and the answer is kept in memory only, never on disk.

On Android, when you share a YouTube video link to **Watch with Intention** and it is allowed by your rules or granted a pass, Intention plays that video inside the app directly from YouTube's privacy-enhanced embed domain (`youtube-nocookie.com`). That playback goes directly from your device to YouTube, never through Intention's backend.

The store's own purchase receipt is also sent to Intention's backend each time you buy coaching credit, so it can be verified with Apple or Google. Apple and Google receive your payment details; Intention never does.

### Requests about your coaching credit

Coaching credit involves several further requests to Intention's backend. None of them carries any part of a conversation. The one described in detail below is the one worth spelling out, because of what it could otherwise be mistaken for; the rest are the ordinary machinery of a purchase and are listed after it.

- **Looking for credit that a reinstall left behind** (`POST /v1/entitlement/recover`). Coaching credit is attached to an identifier for this device, because there is no account behind it to look you up by. On Apple it is random, made once and kept in the Keychain. On Android it is worked out from the ID Android gives this app on this device (`ANDROID_ID`), so that a reinstall arrives at the same one even with your phone's backup off. Only a one-way hash of that ID leaves your phone, never the ID itself. Android gives every developer's apps a different one, so ours can't be matched with anyone else's, and a factory reset changes it. Installs from before this change have a random identifier instead, and send both, so that their credit can be found after a reinstall too. When this device holds no working coaching credit, and only then, the app asks the backend whether a balance is still attached to that identifier. It sends the identifier (both, on those older Android installs) and which store you bought through, and nothing else: no name, no email, no store account, no message content. Nothing is written to the backend's records on either the hit or the miss — the identifier you sent is not stored, and a miss creates nothing at all; a hit is noted in the ordinary server log described above, as the same one-way hash the log already carries for a coach request. Its answer is either your balance or "nothing here". A "nothing here" is remembered locally for 24 hours so the question isn't repeated on every settings open, which makes this at most one request per device per day; a "here it is" ends the asking altogether. Pressing "Restore credit from a previous install" in Settings sends exactly the same request on demand.

  We spell this one out because of what it could be mistaken for. A request that goes out per install, on a schedule, carrying an identifier that survives reinstalls, is shaped like an "is this copy still out there" ping — the very thing Intention deliberately does not do (there is no analytics, no crash reporting, and no uninstall callback). It exists only to give people back credit they paid for, it is not sent on the custom-API-key path, and this paragraph is here so that the shape of it is on the record rather than left to be discovered.

### The page your browser opens after you remove the extension

When you remove Intention from Chrome or Firefox, the browser opens a public page on GitHub explaining what was lost ([docs/LEAVING.md](docs/LEAVING.md)). This happens through `chrome.runtime.setUninstallURL`, entirely inside the browser and *after* Intention is already gone: no code of ours runs, there is no callback, and the address carries no identifier of any kind. **That request goes to GitHub, not to Intention — Intention is not told that you uninstalled it, and has no way to be.**

It deliberately does not point at Intention's backend, which writes the access log described above for every request it receives. Pointing it there would have turned every removal into a logged event — an uninstall ping — which is precisely the thing this policy says Intention does not do.

The remaining coaching-credit requests, for completeness, all to the same backend and none carrying any part of a conversation:

- `POST /v1/entitlement/verify` — hands the store's receipt over to be checked with Apple or Google. Sent when you buy credit, and again if a stored entitlement stops verifying or needs re-stamping. It carries the identifier described above.
- `POST /v1/entitlement/refresh` — asks what your balance is now, using the token you already hold. Sent when the app has reason to think its cached copy is stale. On Android it is also sent once by installs that hold credit under the older random identifier, with the device identifier described above, so the backend can keep a link between the two. The link is stored as one-way hashes and goes when you delete your coaching data.

Apart from all of the above, from the requests to the site itself described earlier, from a report you choose to send, and, only if you sign in, the requests to Google Firebase (and to Apple or Google to sign in) that keep your account and synced list, Intention makes no network requests on any platform.

Where "not on the custom-API-key path" is claimed above, it means the request is not made *because of* coaching: the recovery requests check the route and ask nothing on it. It does not mean the requests in this list are unreachable — if you bought coaching credit and later switched to your own key, pressing a button that is about that credit still sends the request that button is for. Nothing about your conversations goes with it, on any path.

## Reporting a coach message

The coach is a language model, and a language model can say something wrong, cruel, or worse. Press and hold any message the coach wrote and you can report it.

Sending a report transmits, to Intention's backend:

- the message you reported,
- the message you sent immediately before it, because a reply usually can't be judged without knowing what it answered,
- whatever note you chose to type,
- which provider and model produced it, and
- if you are on the coaching-credit path, the same hashed purchase identifier described above — so that repeated reports can be recognised as coming from one person. If you use your own API key, there is no such identifier and none is created.

Nothing else from the conversation is included. **This is the only case in which anything from a Custom API key user's conversation reaches Intention**, it only happens on that explicit action, and the app states what it is about to send before you confirm.

Reports are kept for up to 180 days and are used for one thing: working out what the coach is getting wrong and fixing it.

## Data collection categories (store disclosures)

For app-store data-safety disclosures (Firefox Add-ons, Google Play, Apple App Store), Intention declares:

- **Email address and user ID** (only with an account) — to sign you in and find your synced list.
- **Your blocked list and rules** (only with an account) — stored in Firebase to sync your devices.
- **Browsing activity** — domain names and time-on-site are read from your local usage stats and included in coach requests.
- **App activity** (Android/iOS) — which blocked app you opened and time-on-app, read from your local usage stats and included in coach requests.
- **On-screen text** (Android, only with "Let the coach read what's on screen" turned on) — the title and visible text of the blocked app or page as the coach opened (which can include posts, comments, messages, and names), as described under "App-detection permissions". The title of what was on screen when a pass began may also be kept with that pass on your device and sent at check-in when the time runs out (unless you have turned the setting off), and coach replies that repeat some of it are stored in your 30-day on-device chats.
- **Personal communications** — your chat messages with the coach, together with a shortened form of your conversations from the past 30 days, are transmitted to the LLM provider you configured (via Intention's backend on the coaching-credit path, which does not store them), and a message you choose to report is transmitted to Intention.
- **Website content** — details of the page you were opening (its address, page title, and where one exists a summary such as a YouTube video's title, channel, channel ID, length, category, chapters, and truncated description, a thread's title and forum, or a search's text) are included in coach requests and, when Automatic YouTube checking is enabled, in automatic YouTube video classification requests, as described under "What is sent, and where".

On the coaching-credit path these are sent to Intention's backend and on to its LLM provider; on the Custom API key path they are sent only to the provider you chose, using your own key, and never to the developer. The list of apps installed on your Android device (used only for the block-list picker, see above) is not included in any of these categories because it is never transmitted anywhere.

## Your controls

- Change or remove your blocklist, context, or custom API key at any time from the Options page (extension) or Settings (Android/iOS app).
- Read back or delete your coach conversations under Settings → Coach → Conversations. "Clear conversations" deletes every one kept on the device, and the coach stops remembering them. "Delete my coaching data" (below) deletes them too.
- View your purchase history in the App Store or Google Play. Coaching credit is a one-time top-up, not a subscription — there's nothing recurring to manage or cancel.
- Download your usage as a CSV file from Settings → Today (browsers only). It is written on your device from the numbers already there and holds dates, sites, minutes and visit counts. The reasons you typed and your conversations are not in it.
- Save a copy of your blocklist from Settings → Blocking → Leaving Intention. The file it writes stays on your device; nothing is uploaded, and it deliberately excludes your API key, your coaching credit and your usage history.
- Uninstalling the extension or app deletes all locally stored data (blocklist, stats, context, entitlement, key) per your browser's or OS's standard app/extension-storage cleanup behavior. One exception on Android: the identifier your coaching credit is attached to (and the date it was created) is kept outside the app, deliberately, so that credit you have paid for is still yours if you reinstall. It is stored in two places. The first is Android's own app backup. The second is Google's Block Store, a small store run by Google Play services: it keeps the identifier on the device across an uninstall and reinstall (when Backup is turned on under Settings → Google → Backup), and it is also backed up to your Google account, end-to-end encrypted where your device supports it (Android 9 or later with a screen lock), so that it can be carried to a new phone when you restore that phone from your Google backup. Because Block Store belongs to Google Play services rather than to Intention, uninstalling Intention or clearing its app data does not remove it. Deleting your device backup from your Google account removes the backed-up copy, and clearing Google Play services' storage on the device removes the local one. It has nothing else attached to it, and Intention sends it nowhere except to its own backend in the coaching-credit requests described above. Removing those copies does not make a reinstall unrecognisable, because the app can work the identifier out again from the device; to remove what it leads to, use **Delete my coaching data**, described next.
- An account is optional, and there is no telemetry opt-out to make. Delete the account under **Settings → Account**. To have the coaching-credit record removed, use **Settings → Privacy → Delete my coaching data** in the app. It deletes your balance and the reports you sent, and unlinks your purchases, straight away, and deletes the coach conversations and the coach's notes ("What your coach has noticed") kept on that device. If you no longer have the app, follow the steps at <https://maybeitssoftware.co.uk/intention/delete-data>. Any unused credit is lost when you delete.

## Changes to this policy

If Intention's data flows change (e.g. a new provider integration), this file will be updated and the version history is visible in the project's git log.

## Contact

Intention is published by **MaybeItsSoftware Ltd**, a company registered in the United Kingdom, which is the data controller for the limited processing described above.

Questions about this policy: open an issue on the project's GitHub repository, or email <privacy@maybeitssoftware.co.uk>.
