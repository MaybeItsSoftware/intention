## [1.12.0](https://github.com/MaybeItsSoftware/intention/compare/v1.11.1...v1.12.0) (2026-12-27)

### Features

* **android:** watch shared videos in a clean player ([f34c996](https://github.com/MaybeItsSoftware/intention/commit/f34c996c56d9c9dc9a6ae17464f477b23bdb07f1))
* **badge:** today's use so far, counted live during a pass ([8aec47e](https://github.com/MaybeItsSoftware/intention/commit/8aec47e7a3554c00b6b3605bcdb99f7dfb599d9c))
* **gate:** an optional wait, and a line in your own words with today's numbers ([7fd067b](https://github.com/MaybeItsSoftware/intention/commit/7fd067baa8fe2fb755e3f8dc3c12beca33f62a93))
* hide YouTube distractions, focus mode, per-weekday hours ([744b072](https://github.com/MaybeItsSoftware/intention/commit/744b072acc1355496d2112ea0b9dfc2ba98f11bf))
* judge what something is - study passes, trusted channels, planned events ([226ee32](https://github.com/MaybeItsSoftware/intention/commit/226ee32a3f5773637edb17a4e17da2b3b42ebae9))
* make the automatic YouTube check opt-in ([c89ba80](https://github.com/MaybeItsSoftware/intention/commit/c89ba801e519ef264d40b67fffbf2706b08cb494))
* **setup:** show what the time comes to over a year ([a5737f4](https://github.com/MaybeItsSoftware/intention/commit/a5737f4967544903e483fb4be091af716b260ded))
* **sites:** a site can be set to never open ([00c24bf](https://github.com/MaybeItsSoftware/intention/commit/00c24bff75a2404a8d4749313c14aab861be1152))
* **sites:** show a site in black and white ([6b77c07](https://github.com/MaybeItsSoftware/intention/commit/6b77c073506de4514327970debdf886d2a67f739))
* **stats:** download usage as a CSV file ([cc6eade](https://github.com/MaybeItsSoftware/intention/commit/cc6eade87de1224dcb191f65ad5a4051e35d08c1))

### Bug Fixes

* **android:** complete Accessibility disclosure and read nothing without consent ([0eab0a0](https://github.com/MaybeItsSoftware/intention/commit/0eab0a007df9885d46bb11e56eb806ea94aec277))
* **android:** do not crash reading headings on Android 8 ([a9ce3e6](https://github.com/MaybeItsSoftware/intention/commit/a9ce3e6c0f51ff47f466065ebab78347817b9069))
* **android:** keep the player clear of the status bar and say when a link check fails ([d6e45be](https://github.com/MaybeItsSoftware/intention/commit/d6e45bee668ec096d1a4493241bb6508d04be101))
* **android:** never fetch the live site into the study player; refuse encoded paths ([cf0c1ca](https://github.com/MaybeItsSoftware/intention/commit/cf0c1cad3a001099d5b726941edd62a79565d6a8))
* **android:** scope the study player bridge to its own page ([58f12d2](https://github.com/MaybeItsSoftware/intention/commit/58f12d2c83992af0c3925ea73b0015d7c3652111))
* **apple:** bundle the video player files the extension ships ([d40158c](https://github.com/MaybeItsSoftware/intention/commit/d40158c2730cb6cc022a0bff0017ef22bdfae742))
* apply approved loosenings, delay imported unblocks, correct coach pass count ([72414ef](https://github.com/MaybeItsSoftware/intention/commit/72414ef94443597b36291a3dbaa5987eaaeb2869))
* **focus:** gate non-blocked sites when the page never shows its overlay ([1ca29a9](https://github.com/MaybeItsSoftware/intention/commit/1ca29a900f5cbc37a529c1115fc4f91fdd7f1eac))
* gate tabs already open when a site is blocked, and keep coach context out of imports ([79eeb2b](https://github.com/MaybeItsSoftware/intention/commit/79eeb2b6ea87ea2a6c46a3e25ae90ed87bc06d30))
* **gate:** keep a second open tab of a newly blocked site ([ab8fd6a](https://github.com/MaybeItsSoftware/intention/commit/ab8fd6a499eddfb4f6bf4c0a617332e1eb47734e))
* hold four loosenings and keep distraction time out of study time ([42d50f2](https://github.com/MaybeItsSoftware/intention/commit/42d50f228c7a9623544f09ba1d744911b84c75fb))
* **macos:** add a Window menu that reopens the main window ([a76312c](https://github.com/MaybeItsSoftware/intention/commit/a76312c29c5e360a171ead588eaed6aa87f8a197))
* **schedule:** leave a site alone outside its blocking hours ([f01a62e](https://github.com/MaybeItsSoftware/intention/commit/f01a62ed348bef403fb364548d939779a1436d28))
* **server:** use the real Anthropic fast model id ([ba34c64](https://github.com/MaybeItsSoftware/intention/commit/ba34c64b9a9015dfdf419e6de398729499e8c85c))
* **setup:** keep the YouTube check opt-in within the smallest phone screen ([1f2ab2a](https://github.com/MaybeItsSoftware/intention/commit/1f2ab2a16977b22f9b62caa2da9f020429cf2c6b))

## [1.11.1](https://github.com/MaybeItsSoftware/intention/compare/v1.11.0...v1.11.1) (2026-12-24)

### Bug Fixes

* **schedule:** leave a site alone outside its blocking hours ([#23](https://github.com/MaybeItsSoftware/intention/issues/23)) ([015caed](https://github.com/MaybeItsSoftware/intention/commit/015caed8ec547f130cb45a0b5cd4f15a7039c5c4))

## [1.11.0](https://github.com/MaybeItsSoftware/intention/compare/v1.10.0...v1.11.0) (2026-12-04)

### Features

* **android:** enforce pinned passes from the address bar ([d165c33](https://github.com/MaybeItsSoftware/intention/commit/d165c33f1dbe26343a0f141e0c3afaecf62fd935))
* **android:** pass badge warns, folds and tops up; coach follows the phone theme ([069851a](https://github.com/MaybeItsSoftware/intention/commit/069851a717260c5020126179eadd2fc6ed3512f5))
* the coach can see what's on screen on Android, and notices drift at check-in ([a839df5](https://github.com/MaybeItsSoftware/intention/commit/a839df52dd02bd0b63e2387c1db20174dadabe34))
* the coach can take you to one account or link and pin the pass there; LinkedIn ([0f6401f](https://github.com/MaybeItsSoftware/intention/commit/0f6401fb046d93b633311a1fa2090972f2b9439b))
* the coach recognises Facebook, LinkedIn, Netflix, Threads, Bluesky, HN and more ([752ea6a](https://github.com/MaybeItsSoftware/intention/commit/752ea6a75e829c49947938b113dddd7625779894))
* top up a pass from your own allowance, warn before it ends, kinder check-in ([45ef2b5](https://github.com/MaybeItsSoftware/intention/commit/45ef2b592fbe4530432c0ab31180162f02c3a1bd))

### Bug Fixes

* **android:** gate expired site while the browser's address bar is hidden ([f2a6a85](https://github.com/MaybeItsSoftware/intention/commit/f2a6a857bdb57fb2f2db2c4d8143d8c70b830cb3))

## [1.10.0](https://github.com/MaybeItsSoftware/intention/compare/v1.9.0...v1.10.0) (2026-12-03)

### Features

* add one-tap cut-down controls and step-down nudges ([#13](https://github.com/MaybeItsSoftware/intention/issues/13)) ([130cdde](https://github.com/MaybeItsSoftware/intention/commit/130cdde0b1a9de512de64257050d06e959f7cdef))
* add per-rule schedules for time-based blocking ([#18](https://github.com/MaybeItsSoftware/intention/issues/18)) ([98a94d9](https://github.com/MaybeItsSoftware/intention/commit/98a94d943a90ce06dd0d34533500f77e9a5b08d3))
* add periodic longer allowances with fuller reflection and midpoint check-in ([#17](https://github.com/MaybeItsSoftware/intention/issues/17)) ([daabbea](https://github.com/MaybeItsSoftware/intention/commit/daabbea1ab61a70244e574c5e916d6ffebfab2e2))
* add selectable coach personalities ([#15](https://github.com/MaybeItsSoftware/intention/issues/15)) ([53198f0](https://github.com/MaybeItsSoftware/intention/commit/53198f06d941a964fd037a7f6a99b38739f92d6a))
* hide blocked reels, shorts, and feeds in-page on allowed routes ([#14](https://github.com/MaybeItsSoftware/intention/issues/14)) ([50d93a7](https://github.com/MaybeItsSoftware/intention/commit/50d93a766e34862cd23ecf80affd39b429c077b4))
* improve main app layout, mobile bottom navigation, and site filter ([772f35e](https://github.com/MaybeItsSoftware/intention/commit/772f35e6d5a1957c00054e084aed4d605d7e2aee))
* prompt to set an intention when a new app is installed ([#16](https://github.com/MaybeItsSoftware/intention/issues/16)) ([17efb60](https://github.com/MaybeItsSoftware/intention/commit/17efb608be04f00715798e232ce8fcd8f92f57dc))

### Bug Fixes

* **android:** notice when the phone switches blocking off ([3dd3a79](https://github.com/MaybeItsSoftware/intention/commit/3dd3a7938f70aedeae6fff994ca04f6294abe453))

## [1.9.0](https://github.com/MaybeItsSoftware/intention/compare/v1.8.1...v1.9.0) (2026-12-03)

### Features

* **server:** support OpenAI Workload Identity Federation ([1d4dbfa](https://github.com/MaybeItsSoftware/intention/commit/1d4dbfa4caecbf86987c4367bd0f0fb63532f637))

## [1.8.1](https://github.com/MaybeItsSoftware/intention/compare/v1.8.0...v1.8.1) (2026-11-28)

### Bug Fixes

* **ios:** make the Screen Time pre-prompt lead straight to the system request ([e592303](https://github.com/MaybeItsSoftware/intention/commit/e592303aa9196381490df3936d9f55314d007b53))

## [1.8.0](https://github.com/MaybeItsSoftware/intention/compare/v1.7.0...v1.8.0) (2026-11-28)

### Features

* **server:** break paid sales down into fees, payout, credit and margin ([ecda81f](https://github.com/MaybeItsSoftware/intention/commit/ecda81fa3e1307c56605dc0fc3f79852615fab0e))

## [1.7.0](https://github.com/MaybeItsSoftware/intention/compare/v1.6.1...v1.7.0) (2026-11-28)

### Features

* **server:** count promo-code credit separately from sales in operator stats ([d54f606](https://github.com/MaybeItsSoftware/intention/commit/d54f606b2ea075cd964e3a54f0199ea338325a70))

## [1.6.1](https://github.com/MaybeItsSoftware/intention/compare/v1.6.0...v1.6.1) (2026-11-28)

### Bug Fixes

* **privacy:** delete the coach's notes with my coaching data ([5523705](https://github.com/MaybeItsSoftware/intention/commit/55237057684cd0c3226379f2e895d2a886488290))

## [1.6.0](https://github.com/MaybeItsSoftware/intention/compare/v1.5.0...v1.6.0) (2026-11-28)

### Features

* **coach:** remember the past month of conversations ([7595a95](https://github.com/MaybeItsSoftware/intention/commit/7595a958dc764107bb58428e526e4f2137290ad4))

## [1.5.0](https://github.com/MaybeItsSoftware/intention/compare/v1.4.0...v1.5.0) (2026-11-28)

### Features

* **coach:** let users read back today's coach conversations ([5f77e27](https://github.com/MaybeItsSoftware/intention/commit/5f77e27c07cfe1673d0db707fd41fd536c660172))
* **gate:** choose a shorter length for a fixed-length open ([51c626a](https://github.com/MaybeItsSoftware/intention/commit/51c626afa6207294d2acf184e76a04bd24b85bcb))
* **server:** read-only admin stats endpoint for the operator dashboard ([6a1eb12](https://github.com/MaybeItsSoftware/intention/commit/6a1eb123cd1da362612acf17da474356bd712d76))

### Bug Fixes

* **options:** line Reddit's add buttons up with every other site's ([d20adba](https://github.com/MaybeItsSoftware/intention/commit/d20adbaf5984e63c9e226b34bf141fc69c5d5a78))

## [1.4.0](https://github.com/MaybeItsSoftware/intention/compare/v1.3.4...v1.4.0) (2026-11-22)

### Features

* **coach:** remember three months of reasons, and open every visit on an empty chat ([01a698d](https://github.com/MaybeItsSoftware/intention/commit/01a698d4b6272add3e1974f8a0cdd7361b23452d))
* **gate:** type a visit length instead of stepping to it ([556f5b4](https://github.com/MaybeItsSoftware/intention/commit/556f5b441f495cf2a3646137ec66ab425d76cf7f))
* **privacy:** let users delete their coaching data from the app ([040fa94](https://github.com/MaybeItsSoftware/intention/commit/040fa946f2c5899fb812908dc0bbd4c6b853ad16))
* **server:** admin route to move a balance to a reinstalled device ([1b793e3](https://github.com/MaybeItsSoftware/intention/commit/1b793e349e644c256c091f37a2225faaf235396b))

### Bug Fixes

* **billing:** restore finished purchases on a new install ([46f5c80](https://github.com/MaybeItsSoftware/intention/commit/46f5c80cb9f9a9df31ba1c9fc3d19f7a317c4c17))
* **macos:** start quietly when launched at login on macOS 15 ([0239ef7](https://github.com/MaybeItsSoftware/intention/commit/0239ef76849c62c379ea529e279c1c8fb23cd7e7))

## [1.3.4](https://github.com/MaybeItsSoftware/intention/compare/v1.3.3...v1.3.4) (2026-11-13)

### Bug Fixes

* **android:** notice and survive a stopped blocker, and keep its crash reports ([96b3671](https://github.com/MaybeItsSoftware/intention/commit/96b367165bc09fa212b004a24c98b321340b3277))

## [1.3.3](https://github.com/MaybeItsSoftware/intention/compare/v1.3.2...v1.3.3) (2026-11-09)

### Bug Fixes

* **android:** keep website passes charging while the address bar is hidden ([e33132c](https://github.com/MaybeItsSoftware/intention/commit/e33132c9223050834d7b30979af6e896af41fa73))

## [1.3.2](https://github.com/MaybeItsSoftware/intention/compare/v1.3.1...v1.3.2) (2026-10-30)

### Bug Fixes

* **android:** open the Play Store app to redeem codes, never the browser ([dcb9dd3](https://github.com/MaybeItsSoftware/intention/commit/dcb9dd3987228df576c10ec0e38485d165cd6c58))

## [1.3.1](https://github.com/MaybeItsSoftware/intention/compare/v1.3.0...v1.3.1) (2026-10-15)

### Bug Fixes

* **android:** detect Accessibility however the setting spells the service ([c9e1420](https://github.com/MaybeItsSoftware/intention/commit/c9e1420af73afaec94ecde03570f621a2c5f2db3))
* **android:** gate on return after a lapsed pass, survive clock changes, keep Block Store ids ([531bfb1](https://github.com/MaybeItsSoftware/intention/commit/531bfb1465b050df16f20d22c231811dd2258db9))
* **apple:** stop clock and time-zone stretch, end short passes on time ([ddbc49b](https://github.com/MaybeItsSoftware/intention/commit/ddbc49bf98d2b7cca498d1831fe72a58021bb234))
* **gate:** close trailing-dot, frame and rollback bypasses; keep credit through failed verifies ([494d37e](https://github.com/MaybeItsSoftware/intention/commit/494d37e473164f87970c1c4b1465c29c5a9062b0))
* **gate:** end a site pass on the page when the check-in alarm is gone ([778ae17](https://github.com/MaybeItsSoftware/intention/commit/778ae176e7c539cd3b4b1fbaea94b4e594bfe931))
* **gate:** gate a followed link once, and keep the coach above the keyboard ([f574325](https://github.com/MaybeItsSoftware/intention/commit/f574325b9ad8d13e011f7d9c7d585a65465fb880))
* **server:** harden Apple JWS checks, cap hosted output, keep reports out of the ledger ([8118925](https://github.com/MaybeItsSoftware/intention/commit/81189253131689bbad49bdca1d7e772ae1815882))

## [1.3.0](https://github.com/MaybeItsSoftware/intention/compare/v1.2.0...v1.3.0) (2026-10-09)

### Features

* **coach:** run the hosted coach on OpenAI and refresh the OpenAI models ([143325c](https://github.com/MaybeItsSoftware/intention/commit/143325c3cd52b844a2f82f20514fbaf8ccf1aed9))

## [1.2.0](https://github.com/MaybeItsSoftware/intention/compare/v1.1.2...v1.2.0) (2026-10-06)

### Features

* **gate:** unlock a minute at a time, and ask why only past a threshold ([14980c0](https://github.com/MaybeItsSoftware/intention/commit/14980c065be597a6fb8bb0fa38f6e269f1032b93))

## [1.1.2](https://github.com/MaybeItsSoftware/intention/compare/v1.1.1...v1.1.2) (2026-10-03)

### Bug Fixes

* **android:** show a redeemed code's credit instead of leaving it on the server ([8734d06](https://github.com/MaybeItsSoftware/intention/commit/8734d06eff7793c2b7b0023c4a524f49f393de2d))

## [1.1.1](https://github.com/MaybeItsSoftware/intention/compare/v1.1.0...v1.1.1) (2026-10-03)

### Bug Fixes

* **server:** read a mangled Google service-account key instead of failing every Play verify ([da0c4fe](https://github.com/MaybeItsSoftware/intention/commit/da0c4feac4823c6f2efb025739d5298beb8442c4))

## [1.1.0](https://github.com/MaybeItsSoftware/intention/compare/v1.0.0...v1.1.0) (2026-10-02)

### Features

* **android:** offer to block the app of a blocked site that is already installed ([7a64637](https://github.com/MaybeItsSoftware/intention/commit/7a64637b04b40d34702af208fc044c24f5bb4106))
* **android:** return to Intention by itself once Accessibility is on ([c43ba9b](https://github.com/MaybeItsSoftware/intention/commit/c43ba9b7d1751741eb7ffb2fc598e2f7ec18d520))
* **gate:** one-tap visit lengths on a daily-time gate ([aabbdd3](https://github.com/MaybeItsSoftware/intention/commit/aabbdd35285dbecd458963c7516356cf7d442b15))

### Bug Fixes

* **android:** ask for explicit consent before opening Accessibility settings ([fd4d123](https://github.com/MaybeItsSoftware/intention/commit/fd4d123714d57c0dbdcedf8713e3d0aecea1cc21))
* **android:** close four ways a blocked app or site stayed open ([ed5810f](https://github.com/MaybeItsSoftware/intention/commit/ed5810f9909985348723dc3a09cc300484af20f7))
* close the ways round a blocked site's app, and give iOS apps a daily budget ([ba9fb9b](https://github.com/MaybeItsSoftware/intention/commit/ba9fb9b8e8fccb0656c369e5b5d1ab45eb5df331))
* **gate:** don't show a daily budget as spent when the worker is asleep ([5969633](https://github.com/MaybeItsSoftware/intention/commit/59696339da140a384620eca22c1b3cebbc0df90f))
* **ios:** keep Screen Time and the worker agreeing about app passes ([c02c6c8](https://github.com/MaybeItsSoftware/intention/commit/c02c6c87d0e70bd93e44c985fc5763d9a001c4ea))
* **options:** let a deferred allowance switch be edited as a draft ([4426094](https://github.com/MaybeItsSoftware/intention/commit/442609481fe042116c5a5b37890937b295c141e9))
* **options:** make the allowance controls usable on a phone ([f7574d1](https://github.com/MaybeItsSoftware/intention/commit/f7574d18377c77ef7184b1c03d7b4f80f1793d42))
* stop a daily budget leaking free time across a mode switch or midnight ([326ecc8](https://github.com/MaybeItsSoftware/intention/commit/326ecc87577dd97e4aaff097de7cc32ba316af84))

## [1.0.0](https://github.com/MaybeItsSoftware/intention/compare/v0.24.4...v1.0.0) (2026-09-25)

### ⚠ BREAKING CHANGES

* **release:** Intention leaves 0.x. This is the first 1.0.0 release on
every platform (Chrome, Firefox, Safari, iOS, macOS and Android).

Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>

### Features

* **android:** block a newly installed app when its website is blocked ([5775b2c](https://github.com/MaybeItsSoftware/intention/commit/5775b2cdd48d155952b93c0fa1df0effa806dbf7))
* **ios:** add an "I'm finished" button that ends a pass early ([08baf89](https://github.com/MaybeItsSoftware/intention/commit/08baf89e2b60ca24fab534989c98e717dbf91dac))
* **ios:** remind to block the app for a blocked website ([63425f4](https://github.com/MaybeItsSoftware/intention/commit/63425f485f965e1a431659e8fb0cc043ab6a6853))
* start new sites and apps on 30 minutes a day ([1f1e764](https://github.com/MaybeItsSoftware/intention/commit/1f1e764b9f9d15bcbe8dd1337fe9bb680e530498))

### Bug Fixes

* **android:** end a pass once its app has been left for a minute ([8391a15](https://github.com/MaybeItsSoftware/intention/commit/8391a151e6213b21ac08ffa3199166404e2d9d3e))
* **ios:** re-block apps when a pass shorter than 15 minutes ends ([2f87c79](https://github.com/MaybeItsSoftware/intention/commit/2f87c79c6d84b151e3b471066b43aee1d9e05a03))
* **mac:** start the login item launch as an accessory ([fb8cb5e](https://github.com/MaybeItsSoftware/intention/commit/fb8cb5e19795e3cfd8abcebdbb45ce73c025c66f))
* **options:** describe the login switch as a background check ([91193c0](https://github.com/MaybeItsSoftware/intention/commit/91193c041f9f6d37a561831818f34c2526726c96))
* **web:** keep a live pass when the same site opens in a new tab ([1faa6a0](https://github.com/MaybeItsSoftware/intention/commit/1faa6a0ca74112525f4fb90b88bb720cd65f9995))

### Miscellaneous Chores

* **release:** release Intention as 1.0.0 ([cd0c003](https://github.com/MaybeItsSoftware/intention/commit/cd0c00314c07e6d3118fbd448b857b50aee67b6d))

## [0.24.4](https://github.com/MaybeItsSoftware/intention/compare/v0.24.3...v0.24.4) (2026-09-20)

### Bug Fixes

* restore blocking screen icons and popup styling ([2c8bccc](https://github.com/MaybeItsSoftware/intention/commit/2c8bccc66ffaaff84b0c21565e3e8c775db73388))
* share website pass time across browser tabs ([e669af7](https://github.com/MaybeItsSoftware/intention/commit/e669af7f0ebb6e59c0f4987397529932475a5b62))

## [0.24.3](https://github.com/MaybeItsSoftware/intention/compare/v0.24.2...v0.24.3) (2026-09-18)

### Bug Fixes

* include site icons and prepare Android internal build 66 ([298fa44](https://github.com/MaybeItsSoftware/intention/commit/298fa44dc86e59c27f1cde2d86bbabfaf998a91e))

## [0.24.2](https://github.com/MaybeItsSoftware/intention/compare/v0.24.1...v0.24.2) (2026-09-16)

### Bug Fixes

* **settings:** remove redundant exit sections ([aa57008](https://github.com/MaybeItsSoftware/intention/commit/aa57008a53da025f582387ab095654b89ec86f28))

## [0.24.1](https://github.com/MaybeItsSoftware/intention/compare/v0.24.0...v0.24.1) (2026-09-16)

### Bug Fixes

* clarify settings controls and scheduled changes ([18ed956](https://github.com/MaybeItsSoftware/intention/commit/18ed956d0fe67887a1ef9f3b09900fb8c9169edc))

## [0.24.0](https://github.com/MaybeItsSoftware/intention/compare/v0.23.1...v0.24.0) (2026-09-15)

### Features

* **activity:** send Safari's website time to the iPhone and Mac apps ([3f1b91b](https://github.com/MaybeItsSoftware/intention/commit/3f1b91b37c31e63cba458a5434d46403eba67759))
* **billing:** browsers run on an API key only; no codes anywhere ([8b6cfe1](https://github.com/MaybeItsSoftware/intention/commit/8b6cfe1be3650b369d1458763846689f1fbf71b0))
* **billing:** drop recovery codes from the apps and Safari; fix versionName for CI ([f0c0fea](https://github.com/MaybeItsSoftware/intention/commit/f0c0feafcd7c962e3eb16c97335237b24d38ec33))
* **billing:** drop the Restore coaching credit box from the app builds ([1e50152](https://github.com/MaybeItsSoftware/intention/commit/1e5015290b28a1be3ddd32f601fba510d8147ced))
* **gate:** show the last seven days of usage on the gate ([edd7ccb](https://github.com/MaybeItsSoftware/intention/commit/edd7ccb50158ffc73e2947f7e5341b55641d272a))
* **mac:** the Mac app opens the real settings page instead of a status window ([bf070d8](https://github.com/MaybeItsSoftware/intention/commit/bf070d836246b981936c7d20acf81d02e28f8730))
* **options:** a Today dashboard, and a sidebar layout for wide windows ([4baff78](https://github.com/MaybeItsSoftware/intention/commit/4baff78dbf36e4bfadc3ca53b2e2728371ee6696))
* **parts:** always allow chosen accounts on a blocked site ([eb973e0](https://github.com/MaybeItsSoftware/intention/commit/eb973e09e0ad09dfc583ca8b7189f78d32f6c077))
* **server:** remove the access-code, redeem and recovery-code endpoints ([176a945](https://github.com/MaybeItsSoftware/intention/commit/176a945f55943486bff02564b25f8fa3078414f5))
* **sync:** add private cross-device settings sync ([ef899d3](https://github.com/MaybeItsSoftware/intention/commit/ef899d33e493fe3fe35aef4cd60f655a4500796b))
* add daily intentions, usage reports, Reddit exceptions, and foreground passes ([091ead6](https://github.com/MaybeItsSoftware/intention/commit/091ead6912aac9e31f67684650bcf8938e859bf8))
* replace blocking modes with daily intentions and a one-question setup ([dcbd054](https://github.com/MaybeItsSoftware/intention/commit/dcbd0544cc449ca3eef4efdcf8c6b5225650a853))

### Bug Fixes

* **setup:** fit every setup page to the screen and fill Android edge to edge ([e5e3382](https://github.com/MaybeItsSoftware/intention/commit/e5e33823326f1faf48d5941f926d057f2e6cd9fb))
* **sync:** stop the settings page throwing on load ([726006b](https://github.com/MaybeItsSoftware/intention/commit/726006b535426e2900f625d10300c14d767be163))

## [0.23.1](https://github.com/MaybeItsSoftware/intention/compare/v0.23.0...v0.23.1) (2026-09-03)

### Bug Fixes

* **apple:** ship the nine files the iOS app itself was built without ([1138ede](https://github.com/MaybeItsSoftware/intention/commit/1138ede818102f75aa470424438f0cd04c3e9815))

## [0.23.0](https://github.com/MaybeItsSoftware/intention/compare/v0.22.1...v0.23.0) (2026-09-03)

### Features

* **android:** recognise sections inside an app, and interpose on uninstall ([c001062](https://github.com/MaybeItsSoftware/intention/commit/c001062df8868f28ce1013ece0fc48472fc6c627))
* **android:** recognise sections inside an app, and interpose on uninstall ([12caf1f](https://github.com/MaybeItsSoftware/intention/commit/12caf1f530def75d53ec3d5f333b949e08aa024e))
* **android:** show the pass you were granted while it runs ([ae29119](https://github.com/MaybeItsSoftware/intention/commit/ae29119966dcb18abcbfc4406b7cd609f5774cbc))
* **apple:** recover a balance on a fresh install, and notice a disabled extension ([319b570](https://github.com/MaybeItsSoftware/intention/commit/319b57031555a1d355c03397f41b27fe40811ea6))
* **apple:** recover a balance on a fresh install, and notice a disabled extension ([75db0b3](https://github.com/MaybeItsSoftware/intention/commit/75db0b3e9896a4644c7ca54f6244b0d5a3d3eea0))
* **billing:** credit store promo codes so testers can be given credit ([3f86645](https://github.com/MaybeItsSoftware/intention/commit/3f86645e66349c1385d7a60d30b8f669b199bb5d))
* **billing:** offer a user's own key on Android, and calm the paywall down ([0486c06](https://github.com/MaybeItsSoftware/intention/commit/0486c06a9045f6057596df94cd2c4ffd9b66bfe6))
* **billing:** show the balance, and let a reinstall find its credit ([252f3fc](https://github.com/MaybeItsSoftware/intention/commit/252f3fc5140f75123c1189d0254e01ecfdd22b8f))
* **billing:** show the balance, and let a reinstall find its credit ([44aa3c3](https://github.com/MaybeItsSoftware/intention/commit/44aa3c386e86f7828d33b4e072b2110276c12f6e))
* **catalogue:** drop six sites from the suggestion list ([bbf1ea3](https://github.com/MaybeItsSoftware/intention/commit/bbf1ea350c5167d6ddf2ff7778acb01de6451278))
* **coach:** enforce the quick-check lane mechanically ([b390c5b](https://github.com/MaybeItsSoftware/intention/commit/b390c5b9597d400a39b85e1e174de0b92a6f0bdd))
* **coach:** go strict once the day's lenient window is spent ([8d02603](https://github.com/MaybeItsSoftware/intention/commit/8d0260316b296e49bffdd12106b54ae715e1c7b5))
* **coach:** report a coach message by pressing and holding it ([0974231](https://github.com/MaybeItsSoftware/intention/commit/0974231b16e6bbc74f3e57861cf21fa69d4fec56))
* **design:** retheme onto the house palette, light and dark ([761a24b](https://github.com/MaybeItsSoftware/intention/commit/761a24baf6937e406824f131a3b9498ff32a3956)), closes [#3b82f6](https://github.com/MaybeItsSoftware/intention/issues/3b82f6) [#0f1115](https://github.com/MaybeItsSoftware/intention/issues/0f1115) [#intention-root](https://github.com/MaybeItsSoftware/intention/issues/intention-root) [#intention-root](https://github.com/MaybeItsSoftware/intention/issues/intention-root) [#007fff](https://github.com/MaybeItsSoftware/intention/issues/007fff) [#007fff](https://github.com/MaybeItsSoftware/intention/issues/007fff)
* **gate:** route quick-check loosening through the coach ([d36abf2](https://github.com/MaybeItsSoftware/intention/commit/d36abf21c36fa4075507527172f49e41bb928d87))
* **gate:** scope a pass to one page, block parts of a site, and gate leaving ([197070d](https://github.com/MaybeItsSoftware/intention/commit/197070dfc0c088696163b7c2b16b08d31b2b5f47))
* **gate:** scope a pass to one page, block parts of a site, and gate leaving ([985979f](https://github.com/MaybeItsSoftware/intention/commit/985979f9fa36719d2ccb02278d521822854f1d85))
* **ios:** show a live timer for the length of a granted pass ([ae74311](https://github.com/MaybeItsSoftware/intention/commit/ae74311877dfe2ed6d317eeabc9f09836985cdf8))
* **onboarding:** ask what each site is for, and tell the coach ([205e6c8](https://github.com/MaybeItsSoftware/intention/commit/205e6c818c53087bfcc6b947d4cbb48d0c61f861))
* **onboarding:** rebuild the setup wizard and open up AI access ([aee2bf9](https://github.com/MaybeItsSoftware/intention/commit/aee2bf9681db6eddcf4d45abaea2f52eb5d0cb96))
* **onboarding:** say how long the per-service run is ([0ae0e9e](https://github.com/MaybeItsSoftware/intention/commit/0ae0e9ebda59042698bf088d46c0aada7b306d6c))
* **options:** per-site quick-check control and onboarding mention ([7c6a040](https://github.com/MaybeItsSoftware/intention/commit/7c6a04054f0dc5112d920c71589400af1111d4ca))
* **parts:** add the one place a URL is turned into a section or a page ([3a01f32](https://github.com/MaybeItsSoftware/intention/commit/3a01f32fb8429f5983062a183fa01f33ff953201))
* **parts:** add the one place a URL is turned into a section or a page ([f928cec](https://github.com/MaybeItsSoftware/intention/commit/f928cec406b564dff088fe511d1e8c480a1f3cef))
* **prompts:** teach the coach the quick-check lane ([b56be2a](https://github.com/MaybeItsSoftware/intention/commit/b56be2a68a5bd61aa7ea3cf96548647aa3b87a7c))
* **providers:** modernise the Groq model list around gpt-oss ([255b0eb](https://github.com/MaybeItsSoftware/intention/commit/255b0ebdc50b9726417f24fab3566a883668176c))
* **server:** give a surviving account id a way back to its balance ([8d789e9](https://github.com/MaybeItsSoftware/intention/commit/8d789e9c927c2f5e1fd2f7ceb7141740fc796003))
* **server:** give a surviving account id a way back to its balance ([fc196e1](https://github.com/MaybeItsSoftware/intention/commit/fc196e15bf6f637d72337df12c4726198474bcef))
* **settings:** controls for section rules, the credit chip and leaving ([82d7cd6](https://github.com/MaybeItsSoftware/intention/commit/82d7cd6615efce09e644b781f904dfaf23cb03a3))
* **settings:** controls for section rules, the credit chip and leaving ([09bab74](https://github.com/MaybeItsSoftware/intention/commit/09bab747be5d6eacd83aa2b1b4b7cc47fb3bbd80))
* **settings:** lay each blocked site and app out as a row you can read ([8d9f1ce](https://github.com/MaybeItsSoftware/intention/commit/8d9f1ce707619c4d32b50668a42e0a7d2035a000))
* **settings:** link the privacy policy, and stop links trapping the app ([42377ae](https://github.com/MaybeItsSoftware/intention/commit/42377ae229259d07b655b8a7956b73bc026ac108))
* **settings:** rebuild the blocked row around one decision ([2a7bd5f](https://github.com/MaybeItsSoftware/intention/commit/2a7bd5fa2f447f7c4c2dfa9e7a6e086ca7c23123))
* **settings:** retire the quick check, move suggestions into the add dialog ([b7f79f0](https://github.com/MaybeItsSoftware/intention/commit/b7f79f0ee0a11240827760ec942ee03089f2a0a5))
* **setup:** ask about every service on one screen, in taps ([b750aea](https://github.com/MaybeItsSoftware/intention/commit/b750aea0211594f33637aa466b0e0d68074486ae))
* **setup:** ask about every service on one screen, in taps ([498e445](https://github.com/MaybeItsSoftware/intention/commit/498e4456878df14cc3562848a02bbc771d535f0b))
* **setup:** drop the two general questions, and put the slider in the wizard ([98385c9](https://github.com/MaybeItsSoftware/intention/commit/98385c9987a2412d4f3603b603ec2ee22440bc56))
* **tracking:** count quick checks in their own lane ([a9f2afb](https://github.com/MaybeItsSoftware/intention/commit/a9f2afb0a9fef087cef33ca126524b9ba397bbd1))

### Bug Fixes

* **android:** give the launcher icon an adaptive definition ([f353601](https://github.com/MaybeItsSoftware/intention/commit/f353601fd74b1f065d60fc26812fa60a0bcaa5f0))
* **android:** stop a blocked video playing on in picture-in-picture over the coach ([03bcc5d](https://github.com/MaybeItsSoftware/intention/commit/03bcc5d38481f7740ddc72a051a05c49027e21c2))
* **apple:** keep background scripts ASCII so Safari stops mangling them ([e760bf9](https://github.com/MaybeItsSoftware/intention/commit/e760bf91395b9b4bf8331021d8c160a14a620a06))
* **apple:** ship the eight source files the extension was built without ([4dde53c](https://github.com/MaybeItsSoftware/intention/commit/4dde53c109d8b3e94e21c36ae07862a1aeec8439))
* **apple:** ship the eight source files the extension was built without ([3317e00](https://github.com/MaybeItsSoftware/intention/commit/3317e00ab006d7f85179834a3ae2c9a6dead6581))
* **billing:** connect Play Billing from the gate, and let a Mac redeem a code ([a7d360f](https://github.com/MaybeItsSoftware/intention/commit/a7d360f2b543f61c6eb2cdcd1e73b3af5a3f7cdd))
* **billing:** credit sandbox purchases up to a cap instead of refusing them ([8c8e2ce](https://github.com/MaybeItsSoftware/intention/commit/8c8e2ce82071657accc85b0654e84ee0d25690f1))
* **billing:** drop the custom API key route from Apple builds ([f8cad2d](https://github.com/MaybeItsSoftware/intention/commit/f8cad2d23bc88601478dacd2805a4f37c95c8f19))
* **billing:** point the native clients at the real backend, and stop the redeem button lying ([4e0982a](https://github.com/MaybeItsSoftware/intention/commit/4e0982a4407aab1ce9b816052eb485ec501033ce))
* **build:** keep one Intention.app so Safari lists one extension ([cf98385](https://github.com/MaybeItsSoftware/intention/commit/cf9838579b50b61a5b3bc8a007c12f65ed555027))
* **build:** point dev:safari at the app build.sh actually produces ([aa9b864](https://github.com/MaybeItsSoftware/intention/commit/aa9b864c5542267c8022beba616150f9878131ff))
* **gate:** stop the only gate Safari has from failing open in silence ([12004e9](https://github.com/MaybeItsSoftware/intention/commit/12004e9b81f8db602237743bc41444e7ebaaebb6))
* **parts:** reject a DNR pattern character whether or not the engine encoded it ([59aa8de](https://github.com/MaybeItsSoftware/intention/commit/59aa8de5a466e5803a80eed723df35a3246ac721))
* **prompts:** tell the coach the real time, to the minute ([645d113](https://github.com/MaybeItsSoftware/intention/commit/645d113987149b792859223c21692a49e6c1356c))
* **release:** pin the changelog preset the notes generator can actually read ([3848bb0](https://github.com/MaybeItsSoftware/intention/commit/3848bb04dbdc016054ede2510711100a41ba73c1))
* **safari:** ship the files the extension actually asks for ([059a770](https://github.com/MaybeItsSoftware/intention/commit/059a770c19432de848c18813291837b6e8693ac5))
* **server:** stop /health writing on demand, and sweep the rate limiter ([cc46653](https://github.com/MaybeItsSoftware/intention/commit/cc46653302f65c5f3b88e70cc9780f6e0a042d30))
* **setup:** say the code instruction once, and prefill the key that is already on disk ([6bc199b](https://github.com/MaybeItsSoftware/intention/commit/6bc199b2a9a28ae81b2457fbb8457b2b277fe52b))

## [0.22.1](https://github.com/MaybeItsSoftware/intention/compare/v0.22.0...v0.22.1) (2026-08-16)

## [0.22.0](https://github.com/MaybeItsSoftware/intention/compare/v0.21.0...v0.22.0) (2026-08-15)

## [0.21.0](https://github.com/MaybeItsSoftware/intention/compare/v0.20.0...v0.21.0) (2026-08-06)

## [0.20.0](https://github.com/MaybeItsSoftware/intention/compare/v0.19.1...v0.20.0) (2026-08-06)

## [0.19.1](https://github.com/MaybeItsSoftware/intention/compare/v0.19.0...v0.19.1) (2026-08-05)

## [0.19.0](https://github.com/MaybeItsSoftware/intention/compare/v0.18.2...v0.19.0) (2026-08-04)

## [0.18.2](https://github.com/MaybeItsSoftware/intention/compare/v0.18.1...v0.18.2) (2026-08-03)

## [0.18.1](https://github.com/MaybeItsSoftware/intention/compare/v0.18.0...v0.18.1) (2026-08-03)

## [0.18.0](https://github.com/MaybeItsSoftware/intention/compare/v0.17.0...v0.18.0) (2026-08-03)

## [0.17.0](https://github.com/MaybeItsSoftware/intention/compare/v0.16.1...v0.17.0) (2026-08-03)

## [0.16.1](https://github.com/MaybeItsSoftware/intention/compare/v0.16.0...v0.16.1) (2026-08-01)

## [0.16.0](https://github.com/MaybeItsSoftware/intention/compare/v0.15.4...v0.16.0) (2026-07-30)

## [0.15.4](https://github.com/MaybeItsSoftware/intention/compare/v0.15.3...v0.15.4) (2026-07-30)

## [0.15.3](https://github.com/MaybeItsSoftware/intention/compare/v0.15.2...v0.15.3) (2026-07-29)

## [0.15.2](https://github.com/MaybeItsSoftware/intention/compare/v0.15.1...v0.15.2) (2026-07-28)

## [0.15.1](https://github.com/MaybeItsSoftware/intention/compare/v0.15.0...v0.15.1) (2026-07-22)

## [0.15.0](https://github.com/MaybeItsSoftware/intention/compare/v0.14.0...v0.15.0) (2026-07-21)

## [0.14.0](https://github.com/MaybeItsSoftware/intention/compare/v0.13.4...v0.14.0) (2026-07-21)

## [0.13.4](https://github.com/MaybeItsSoftware/intention/compare/v0.13.3...v0.13.4) (2026-07-21)

## [0.13.3](https://github.com/MaybeItsSoftware/intention/compare/v0.13.2...v0.13.3) (2026-07-21)

## [0.13.2](https://github.com/MaybeItsSoftware/intention/compare/v0.13.1...v0.13.2) (2026-07-21)

## [0.13.1](https://github.com/MaybeItsSoftware/intention/compare/v0.13.0...v0.13.1) (2026-07-21)

## [0.13.0](https://github.com/MaybeItsSoftware/intention/compare/v0.12.1...v0.13.0) (2026-07-21)

## [0.12.1](https://github.com/MaybeItsSoftware/intention/compare/v0.12.0...v0.12.1) (2026-07-20)

## [0.12.0](https://github.com/MaybeItsSoftware/intention/compare/v0.11.0...v0.12.0) (2026-07-19)

## [0.11.0](https://github.com/MaybeItsSoftware/intention/compare/v0.10.1...v0.11.0) (2026-07-19)

## [0.10.1](https://github.com/MaybeItsSoftware/intention/compare/v0.10.0...v0.10.1) (2026-07-19)

## [0.10.0](https://github.com/MaybeItsSoftware/intention/compare/v0.9.0...v0.10.0) (2026-07-19)

## [0.9.0](https://github.com/MaybeItsSoftware/intention/compare/v0.8.1...v0.9.0) (2026-07-19)
