package uk.co.maybeitssoftware.intention

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.BroadcastReceiver
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.media.AudioManager
import android.os.PowerManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject

class IntentionAccessibilityService : AccessibilityService() {

    companion object {
        private const val TAG = "IntentionAccessService"
        private const val CONTENT_CHECK_THROTTLE_MS = 400L
        private const val INSTALL_SWEEP_INTERVAL_MS = 10 * 60 * 1000L
        // Fire the re-check just after the session's expiration timestamp so
        // the timestamp comparison in sessionExpiresAt sees it as expired.
        private const val EXPIRY_RECHECK_BUFFER_MS = 250L
        // How long to hold off re-showing the coach for a (browser, domain)
        // pair after the user dismisses it and the browser could not be
        // diverted off the blocked page (see CoachingActivity.closeBlockedTab).
        // The blocked tab is still in front, so without this the dedupe-clearing
        // on every browser-foreground event would re-trigger the coach at once.
        private const val DISMISS_DEBOUNCE_MS = 60_000L
        // The same grace when the divert did work. It only has to cover the
        // hand-off — the URL bar can still read the blocked host for a moment
        // while the blank tab opens — and is dropped as soon as the browser is
        // seen off the blocked site, so closing that tab re-arms the coach.
        private const val DIVERTED_GRACE_MS = 10_000L
        // Coaching modes understood by coaching.js (via CoachingActivity).
        private const val MODE_GATE = "gate"
        private const val MODE_CHECKIN = "checkin"
        // How recently a session must have run out for the relaunched coach to
        // open as a check-in rather than a fresh gate.
        private const val CHECKIN_WINDOW_MS = 5 * 60_000L
        // Floor between picture-in-picture pause dispatches, so a stream of
        // content events from a playing PiP surface can't machine-gun the
        // active media session.
        private const val PIP_PAUSE_THROTTLE_MS = 1_000L
        // Floor between picture-in-picture SCANS, whatever they find. The
        // scan is a window-list IPC plus a root fetch per window, and it runs
        // ahead of every accessibility event; throttled only after a pause,
        // it ran at full event rate the rest of the time — which is nearly
        // all of the time.
        private const val PIP_SCAN_INTERVAL_MS = 1_000L
        // A wall-clock jump smaller than this is measurement noise (the two
        // clocks are read a moment apart) or a network nudge too small to
        // matter, and passes are left exactly where they are.
        private const val CLOCK_JUMP_MIN_MS = 2_000L
        // How long a blocked site is left on screen before it is gated, when
        // that site's app is installed. Following a link to it (from a chat,
        // a mail, a search result) loads it in the browser or a Custom Tab
        // first and then hands it to the app; gating straight away put the
        // coach in front of the browser, which then could not start the app —
        // Android stops a covered app launching activities — so the user met
        // the site's gate, then the app's, or a pass for a page they never
        // meant to be on. This is long enough for the hand-off and no longer:
        // if the browser is still on the site when it runs out, it is gated.
        private const val APP_HANDOFF_WAIT_MS = 1_500L
        // How often the same caught error is written to the crash log.
        private const val CAUGHT_RECORD_INTERVAL_MS = 60_000L

        @Volatile
        var instance: IntentionAccessibilityService? = null
            private set

        // Best-effort address-bar view IDs for popular Android browsers. These are
        // internal view IDs, not a public API, so a browser update can rename them
        // and silently stop matching for that browser.
        private val BROWSER_URL_BAR_IDS: Map<String, List<String>> = mapOf(
            "com.android.chrome" to listOf("url_bar"),
            "com.chrome.beta" to listOf("url_bar"),
            "com.chrome.dev" to listOf("url_bar"),
            "com.chrome.canary" to listOf("url_bar"),
            "com.microsoft.emmx" to listOf("url_bar"),
            "com.brave.browser" to listOf("url_bar"),
            "com.vivaldi.browser" to listOf("url_bar"),
            "com.kiwibrowser.browser" to listOf("url_bar"),
            "com.sec.android.app.sbrowser" to listOf("location_bar_edit_text"),
            "org.mozilla.firefox" to listOf("mozac_browser_toolbar_url_view", "url_bar_title"),
            "org.mozilla.firefox_beta" to listOf("mozac_browser_toolbar_url_view", "url_bar_title"),
            "org.mozilla.fenix" to listOf("mozac_browser_toolbar_url_view"),
            "org.mozilla.focus" to listOf("mozac_browser_toolbar_url_view"),
            "com.duckduckgo.mobile.android" to listOf("omnibarTextInput"),
            "com.opera.browser" to listOf("url_field"),
            "com.opera.browser.beta" to listOf("url_field"),
            "com.opera.gx" to listOf("url_field"),
            // Lower-confidence entries: view IDs guessed from the browser's
            // underlying engine rather than confirmed on-device.
            "com.opera.mini.native" to listOf("url_field"),
            "com.opera.mini.native.beta" to listOf("url_field"),
            "com.UCMobile.intl" to listOf("address"),
            "com.ecosia.android" to listOf("mozac_browser_toolbar_url_view"),
            "com.cloudmosa.puffinFree" to listOf("address_bar", "url"),
            "com.cloudmosa.puffin" to listOf("address_bar", "url")
        )

        // ===================================================================
        // LEAVING: INTERPOSING WHEN THE USER HEADS FOR UNINSTALL
        // ===================================================================
        //
        // The boundary for the leaving detector: it never passes Settings
        // nodes to the coach, and NEVER drives an accessibility action.
        // Everything below answers exactly one question
        // — "is Settings showing Intention's own App info page, or this
        // service's own page under Accessibility?" — from the fixed table of
        // package names and view-id suffixes compiled into the APK, and its
        // only response is to launch OUR OWN activity. From there it is the
        // ordinary WebView flow: the same leaving conversation the browser
        // build opens at options.html?leave=1, one flow with two entry points.
        //
        // Note "this service's own page", not "the Accessibility list". An
        // earlier version matched the list, which is to say it matched every
        // accessibility service installed on the device, ours among them;
        // the head of RemovalSurface.kt records what that cost the user who
        // had gone there for a screen reader.
        // The model is never shown a Settings node, never asked what to look
        // for, and cannot press anything. Play's AccessibilityService policy requires
        // this automation to be deterministic, rule-based and script-
        // following; a `setOf` of literals and a bounded walk is what that
        // looks like. If a future change lets the model choose what to match
        // on, or lets anything here call `performAction`, the app becomes
        // removable from Play — the same rule the head of AppParts.kt states.
        //
        // Deliberately NOT performGlobalAction(GLOBAL_ACTION_BACK). Fighting
        // the user for control of the Back button is the behaviour that gets
        // an accessibility app pulled, and worse, it traps people: they are
        // pressing the one control that is supposed to always work and it is
        // not working. Launching over the top interrupts just as well, is
        // dismissible with the very Back press we refuse to steal, and leaves
        // Settings exactly where they left it for when they come back to
        // finish the job. They can always finish the job.
        //
        // The Play Permissions Declaration Form must describe this use BEFORE
        // the next publish-android.yml run. That is a release blocker, not a
        // code detail.

        // Settings, as shipped by AOSP and by the skins that replace it. A
        // package missing from here costs nothing but silence on that device;
        // a wrong one costs a walk over an unrelated app's window, which is
        // why this is a fixed set rather than anything matched by prefix.
        private val SETTINGS_PACKAGES = setOf(
            "com.android.settings",
            "com.samsung.android.settings",
            "com.miui.securitycenter",
            "com.oplus.settings",
            "com.coloros.settings"
        )

        // Both floors under how often our activity can appear — the ten-minute
        // debounce and the fifteen-minute stand-down after every outcome —
        // live in LeavePolicy, in shared storage, where a restart of this
        // service process cannot reset them. They used to be a field on this
        // class and thirty seconds long, which is a rate limit rather than a
        // floor; read the head of LeavePolicy.kt before changing either.

        // The bounded walk, with the same numbers and the same reasoning as
        // AppParts.MAX_NODES/MAX_DEPTH — held separately because that bound is
        // tuned for finding a tab strip inside a feed and this one is tuned for
        // finding a header on a Settings page; a future change to either
        // should not silently move the other. 400 handles covers an App info
        // page in full, 12 levels covers its preference list.
        private const val REMOVAL_WALK_MAX_NODES = 400
        private const val REMOVAL_WALK_MAX_DEPTH = 12

        // Which shapes count as "Settings is showing Intention's own page" is
        // RemovalSurfaceMatcher's, not this class's: it is a decision worth
        // testing without a device, and the view ids it turns on belong next
        // to the reasoning about why each one is safe.
    }

    private val lastContentCheckAt = mutableMapOf<String, Long>()
    private val lastSeenHost = mutableMapOf<String, String>()
    // Browsers whose next readable host must be evaluated afresh even if it is
    // the one in lastSeenHost. Kept apart from lastSeenHost on purpose: that
    // map is also what keeps a website pass charging while the address bar is
    // hidden (scrolling, fullscreen video), and wiping it to force a re-check
    // paused the pass instead — after a minute away the background banked
    // only the time before the pause and ended it, so a ten-minute visit
    // came off the day's budget as one.
    private val hostRecheck = mutableSetOf<String>()
    private val dismissedUntil = mutableMapOf<String, Long>()

    private val handler = Handler(Looper.getMainLooper())
    private val expiryRecheck = Runnable { expiryArmedFor = null; recheckForeground() }
    // Which target the pending expiryRecheck is for, so a return to it from
    // the shade re-arms the timer once rather than on every content event.
    private var expiryArmedFor: String? = null
    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == Intent.ACTION_SCREEN_OFF) {
                // Targets read as null while the screen is off; do not let
                // that be remembered as "a quiet app" once it is back on.
                lastActivePackage = null
                ForegroundPass.sync(applicationContext, null)
                SessionOverlay.hide(applicationContext)
                tabCoverOverlay.hide()
                cancelExpiryRecheck()
            } else if (intent.action == Intent.ACTION_SCREEN_ON) {
                recheckForeground()
                sweepInstalledApps()
            }
        }
    }
    private var screenReceiverRegistered = false
    // Passes are wall-clock timestamps, so setting the clock back used to
    // extend every live one by however far it went (see
    // ForegroundPass.afterClockChange). The jump is measured against
    // elapsedRealtime, which no clock change moves: the difference between
    // the two before and after is exactly how far the wall clock was set.
    // Registered at runtime with the other receivers — TIME_SET reaches
    // manifest receivers too, but with this service off there is no blocking
    // for a pass to get round.
    private var clockOffsetSeen = wallClockOffset()
    private val clockReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val offset = wallClockOffset()
            val jump = offset - clockOffsetSeen
            clockOffsetSeen = offset
            val measured = if (kotlin.math.abs(jump) >= CLOCK_JUMP_MIN_MS) jump else 0L
            Log.d(TAG, "Clock changed (${intent.action}), moved ${measured}ms")
            ForegroundPass.afterClockChange(applicationContext, measured)
            // The dismissal graces are wall-clock deadlines too: moved with
            // the clock, or winding it back would stretch a one-minute grace
            // into a free hour on a blocked site.
            if (measured != 0L) {
                for (key in dismissedUntil.keys.toList()) {
                    dismissedUntil[key] = (dismissedUntil[key] ?: continue) + measured
                }
            }
            recheckForeground()
        }
    }
    private var clockReceiverRegistered = false
    // An app installed after setup that is the same service as a blocked site
    // (Instagram, with instagram.com blocked) would be a way round the block,
    // so the background joins it to the blocklist on install — see
    // linkInstalledApp in background.js, which owns the site↔app table and the
    // rules. Registered here rather than in the manifest because Android 8+
    // no longer delivers PACKAGE_ADDED to manifest receivers; this service is
    // what does the blocking, so while it is off there is nothing to protect.
    // An update arrives as a PACKAGE_ADDED too, flagged EXTRA_REPLACING, and
    // is ignored: that app was already here, and a choice already made.
    private val installReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (!A11yConsent.serviceAllowed(this@IntentionAccessibilityService)) return
            if (intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)) return
            val pkg = intent.data?.schemeSpecificPart ?: return
            if (pkg == packageName) return
            val label = getAppLabel(pkg)
            val isLaunchable = try {
                packageManager.getLaunchIntentForPackage(pkg) != null
            } catch (_: Exception) {
                false
            }
            val message = JSONObject()
                .put("action", "appInstalled")
                .put("packageName", pkg)
                .put("label", label)
                .put("launchable", isLaunchable)
            BackgroundJsHelper.init(applicationContext)
            BackgroundJsHelper.sendMessage(message.toString()) { response ->
                Log.d(TAG, "Install of $pkg: $response")
                val shouldPrompt = try {
                    JSONObject(response).optBoolean("shouldPrompt", false)
                } catch (_: Exception) {
                    false
                }
                if (NewAppPrompt.shouldNotify(pkg, packageName, isLaunchable, shouldPrompt)) {
                    NewAppPrompt.notify(applicationContext, pkg, label)
                }
            }
        }
    }
    private var installReceiverRegistered = false
    private var lastInstallSweepAt: Long? = null
    private var lastForegroundPackage: String? = null
    private var lastPipPauseAt = 0L
    private var lastPipScanAt = 0L
    // The active window as of the last event that looked: its package, the
    // target it resolved to, and when a browser's address bar was last read
    // for it. What lets a content event from the same quiet app skip the
    // window fetch entirely — see onAccessibilityEvent.
    private var lastActivePackage: String? = null
    private var lastActiveTarget: String? = null
    private var lastTargetReadAt = 0L
    // Which blocked packages have already eaten their one pause for the
    // current PiP appearance — see checkPipBypass.
    private val pipPausedOnce = mutableSetOf<String>()
    // The site gate held back by APP_HANDOFF_WAIT_MS, if one is waiting.
    private var pendingSiteGate: Runnable? = null

    // An error the event handler caught and survived, and when it was last
    // written down — see onAccessibilityEvent. Kept so one that repeats on
    // every event is recorded once a minute, not dozens of times a second.
    private var lastCaughtSignature: String? = null
    private var lastCaughtAt = 0L
    private var caughtSinceRecorded = 0
    private val tabCoverOverlay by lazy { TabCoverOverlay(this) }

    override fun onCreate() {
        super.onCreate()
        // Before anything else can throw: a crash in this service is what
        // leaves the switch on with nothing blocked, and logcat forgets the
        // trace long before anyone asks. See ServiceHealth.
        ServiceHealth.installCrashRecorder(this)
        ServiceHealth.recordEvent(this, "service created")
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        ServiceHealth.recordEvent(this, "service connected — blocking is running")
        ServiceHealth.markConnected(applicationContext)
        // Keep watching while it runs, and take down a "blocking has stopped"
        // notification now that it is not.
        ServiceWatchdog.arm(applicationContext)
        ServiceWatchdog.check(applicationContext)
        // A pass can outlive this service — a reboot, an app update, the system
        // reclaiming the process — so put its timer back rather than waiting
        // for the next app switch to notice.
        if (!screenReceiverRegistered) {
            registerReceiver(screenReceiver, IntentFilter().apply {
                addAction(Intent.ACTION_SCREEN_OFF)
                addAction(Intent.ACTION_SCREEN_ON)
            })
            screenReceiverRegistered = true
        }
        if (!installReceiverRegistered) {
            registerReceiver(installReceiver, IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply {
                addDataScheme("package")
            })
            installReceiverRegistered = true
        }
        if (!clockReceiverRegistered) {
            clockOffsetSeen = wallClockOffset()
            registerReceiver(clockReceiver, IntentFilter().apply {
                addAction(Intent.ACTION_TIME_CHANGED)
                addAction(Intent.ACTION_TIMEZONE_CHANGED)
            })
            clockReceiverRegistered = true
        }
        // A clock wound back while this service was not running is caught
        // here, on the timestamps alone: a pass that starts in the future ends.
        ForegroundPass.afterClockChange(applicationContext, 0L)
        if (A11yConsent.serviceAllowed(this)) {
            val root = rootInActiveWindow
            val target = foregroundTarget(root?.packageName?.toString(), root)
            ForegroundPass.sync(applicationContext, target)
            SessionOverlay.sync(applicationContext, target)
            sweepInstalledApps()
        }
        tabCoverOverlay.start()
        returnToSetupIfAsked()
    }

    // Brings Intention back once the switch is on, so the user is not left in
    // Settings working out how to get back. Only when the gate's Agree was
    // tapped in the last few minutes: a reboot or an app update reconnects
    // this service too, and that must not throw the app into the foreground.
    // An accessibility service bound by the system may start activities from
    // the background, so this is allowed on Android 10+.
    private fun returnToSetupIfAsked() {
        if (!MainActivity.takeReturnRequest(applicationContext)) return
        try {
            startActivity(
                Intent(this, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
            )
        } catch (e: Exception) {
            Log.e(TAG, "Could not bring Intention back after the switch went on: ", e)
        }
    }

    // The installs installReceiver could not hear, because this service was
    // not running for them. Hands the background every launcher app with its
    // install time; linkInstalledApps in background.js decides which, if any,
    // arrived after setup as the app of a blocked site. At most every ten
    // minutes — the screen comes on far more often than apps get installed.
    private fun sweepInstalledApps() {
        if (!A11yConsent.serviceAllowed(this)) return
        val now = SystemClock.elapsedRealtime()
        lastInstallSweepAt?.let { if (now - it < INSTALL_SWEEP_INTERVAL_MS) return }
        lastInstallSweepAt = now
        val apps = org.json.JSONArray()
        try {
            val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            packageManager.queryIntentActivities(launcher, 0)
                .map { it.activityInfo.packageName }
                .distinct()
                .filter { it != packageName }
                .forEach { pkg ->
                    val installedAt = try {
                        packageManager.getPackageInfo(pkg, 0).firstInstallTime
                    } catch (e: Exception) {
                        return@forEach
                    }
                    apps.put(JSONObject()
                        .put("packageName", pkg)
                        .put("label", getAppLabel(pkg))
                        .put("installedAt", installedAt))
                }
        } catch (e: Exception) {
            Log.w(TAG, "Could not list installed apps", e)
            return
        }
        val message = JSONObject().put("action", "appsInstalled").put("apps", apps)
        BackgroundJsHelper.init(applicationContext)
        BackgroundJsHelper.sendMessage(message.toString()) { response ->
            Log.d(TAG, "Install sweep: $response")
        }
    }

    override fun onDestroy() {
        ServiceHealth.recordEvent(this, "service destroyed")
        if (instance == this) instance = null
        unregisterReceivers()
        ForegroundPass.sync(applicationContext, null)
        cancelExpiryRecheck()
        cancelPendingSiteGate()
        // The pass timer is a window this service added to the WindowManager,
        // so it does not go away with the service: left behind it would sit on
        // the user's screen with nothing left to tick it. Both teardown paths
        // are covered — onUnbind runs when accessibility is switched off,
        // onDestroy when the process is going.
        SessionOverlay.hide(applicationContext)
        tabCoverOverlay.destroy()
        super.onDestroy()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        ServiceHealth.recordEvent(this, "service unbound (switched off, or stopped by the system)")
        ServiceHealth.markUnbound(applicationContext)
        unregisterReceivers()
        ForegroundPass.sync(applicationContext, null)
        SessionOverlay.hide(applicationContext)
        tabCoverOverlay.destroy()
        return super.onUnbind(intent)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        tabCoverOverlay.onConfigurationChanged()
    }

    private fun unregisterReceivers() {
        if (screenReceiverRegistered) {
            unregisterReceiver(screenReceiver)
            screenReceiverRegistered = false
        }
        if (installReceiverRegistered) {
            unregisterReceiver(installReceiver)
            installReceiverRegistered = false
        }
        if (clockReceiverRegistered) {
            unregisterReceiver(clockReceiver)
            clockReceiverRegistered = false
        }
    }

    private fun wallClockOffset(): Long = System.currentTimeMillis() - SystemClock.elapsedRealtime()

    // Every event goes through here. An exception escaping this method takes
    // the whole service down, and Android then marks it crashed and stops
    // binding it while the switch stays on: no blocking at all, silently,
    // until the user toggles it. One bad event is not worth that, so an
    // Exception is caught, recorded (see ServiceHealth) and survived. An Error
    // (out of memory and the like) is left to crash and be recorded by the
    // uncaught handler: carrying on after one is not safe.
    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        try {
            handleAccessibilityEvent(event)
        } catch (e: Exception) {
            Log.e(TAG, "Error handling ${event.eventType} from ${event.packageName}; carrying on", e)
            recordCaught("handling an event from ${event.packageName}", e)
        }
    }

    private fun recordCaught(where: String, e: Exception) {
        val signature = "${e.javaClass.name}: ${e.message} @ ${e.stackTrace.firstOrNull()}"
        val now = SystemClock.elapsedRealtime()
        if (signature == lastCaughtSignature && now - lastCaughtAt < CAUGHT_RECORD_INTERVAL_MS) {
            caughtSinceRecorded++
            return
        }
        val repeats = if (caughtSinceRecorded > 0) " (plus $caughtSinceRecorded repeats of the last one)" else ""
        ServiceHealth.recordCrash(this, "Caught while $where, service kept running$repeats", e)
        lastCaughtSignature = signature
        lastCaughtAt = now
        caughtSinceRecorded = 0
    }

    private fun handleAccessibilityEvent(event: AccessibilityEvent) {
        if (!A11yConsent.serviceAllowed(this)) {
            tabCoverOverlay.hide()
            return
        }
        // Tab covers listen to window-stack changes (keyboard, shade, rotation)
        // as well as window-state and content changes, and apply regardless of
        // passes, blocking hours, or the quiet-app fast path below.
        try {
            tabCoverOverlay.onAccessibilityEvent(event)
        } catch (e: Exception) {
            Log.e(TAG, "Error updating tab cover; carrying on", e)
            recordCaught("updating tab cover", e)
        }

        val eventType = event.eventType
        if (eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            eventType != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED
        ) return

        // Before anything package-specific: a blocked app may be living on in
        // a picture-in-picture window regardless of which app this event is
        // from, so the check can't sit behind the per-package filtering below.
        // It throttles itself to once a second.
        checkPipBypass()

        val packageName = event.packageName?.toString() ?: return

        // Most events are content changes from whatever is already in front,
        // and most of the time that is an app nobody blocked. When the last
        // look found exactly that — same package, no target, not a browser
        // whose page could change under it — there is nothing new to learn,
        // so skip the window fetch and the pass bookkeeping; both were done
        // when it came to the front. A different package's event always looks
        // afresh, which is how a return from the shade is still noticed.
        val quiet = eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED &&
            packageName == lastActivePackage && lastActiveTarget == null &&
            !BROWSER_URL_BAR_IDS.containsKey(packageName)
        if (!quiet) updateForeground(event, packageName)

        // Skip our own app packages
        if (packageName == this.packageName) return

        // Initialize background helper if not already done
        BackgroundJsHelper.init(applicationContext)

        if (eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            Log.d(TAG, "Foreground app changed to: $packageName")
            lastForegroundPackage = packageName

            // On a window state change only, never on the content changes a
            // scrolling Settings list emits by the dozen — see the head of the
            // leaving section in the companion above. Returning when it fired
            // is not a policy, just an economy: our own activity is in front
            // now, so evaluating this Settings window as a blockable app or a
            // browser would be answering a question about a window nobody is
            // looking at.
            if (packageName in SETTINGS_PACKAGES && checkRemovalSurface(event)) return

            if (isAppBlocked(packageName)) {
                Log.d(TAG, "App is blocked: $packageName. Checking for active session...")
                val expiresAt = sessionExpiresAt(packageName)
                if (expiresAt == null) {
                    // "Block only Reels" is answered here, and only here — on a
                    // window state change, never on the content changes a
                    // scrolling feed emits by the dozen. AppParts costs one
                    // prefs read when the target has no part rule, which is
                    // every target that existed before this feature, so the
                    // common path is unchanged. Only a screen we positively
                    // recognised as outside the rule lets the app through:
                    // every flavour of "we could not tell" gates, for both
                    // scopes. See the head of AppParts.kt for why that is the
                    // right way round with an unverified table, and why the
                    // gate has to say so when it happens.
                    val verdict = AppParts.verdictForApp(this, packageName) {
                        rootInActiveWindow ?: getRootFromEvent(event)
                    }
                    if (verdict.gated) {
                        Log.d(TAG, "No active session for $packageName. Blocking and launching Coach!")
                        launchCoachingOverlay(
                            packageName,
                            isApp = true,
                            label = getAppLabel(packageName),
                            partNotice = partNoticeFor(verdict)
                        )
                    } else {
                        // partId is never null here: the only way past the
                        // gate now is a screen we positively recognised.
                        Log.d(TAG, "No active session for $packageName, but its part rule does not " +
                            "cover this section (${verdict.partId}). Letting it through.")
                    }
                } else {
                    Log.d(TAG, "Active session exists for $packageName. Allowing access until $expiresAt.")
                    scheduleExpiryRecheck(expiresAt)
                }
            }

            // A browser coming (back) to the foreground must be re-evaluated
            // even when the URL bar still shows the same host — e.g. the user
            // swiped the coach away and reopened the browser from recents.
            // Drop the dedupe/throttle state so checkWebsiteBlock runs fresh —
            // but keep the host itself, which a live pass needs (hostRecheck).
            if (BROWSER_URL_BAR_IDS.containsKey(packageName)) {
                hostRecheck.add(packageName)
                lastContentCheckAt.remove(packageName)
            }
        }

        val urlBarIds = BROWSER_URL_BAR_IDS[packageName] ?: return
        checkWebsiteBlock(event, packageName, urlBarIds)
    }

    // Update the pass before checking it, and remove its floating window as
    // soon as a different app comes to the foreground.
    private fun updateForeground(event: AccessibilityEvent, packageName: String) {
        val activeRoot = rootInActiveWindow ?: getRootFromEvent(event)
        val activePackage = activeRoot?.packageName?.toString() ?: packageName
        // A browser's address bar is read at most every CONTENT_CHECK_THROTTLE_MS
        // on content events, as checkWebsiteBlock already was: a scrolling page
        // emits them by the dozen, and the bar cannot have changed host in the
        // meantime without a window change or the next read noticing.
        val now = SystemClock.elapsedRealtime()
        val target = if (event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED &&
            activePackage == lastActivePackage && BROWSER_URL_BAR_IDS.containsKey(activePackage) &&
            now - lastTargetReadAt < CONTENT_CHECK_THROTTLE_MS
        ) {
            lastActiveTarget
        } else {
            lastTargetReadAt = now
            foregroundTarget(activePackage, activeRoot)
        }
        lastActivePackage = activePackage
        lastActiveTarget = target
        ForegroundPass.sync(applicationContext, target)
        SessionOverlay.sync(applicationContext, target)
        if (target == null) {
            cancelExpiryRecheck()
        } else if (target != expiryArmedFor) {
            // Back on a target after anything else had the screen — the shade,
            // a dialog, another app. That cancelled the timer above, and an app
            // like Instagram is one long activity that may never send another
            // window-state change to re-arm it, leaving the cut-off to an alarm
            // Android 13+ is free to deliver late. Re-arm once per return.
            val expiresAt = sessionExpiresAt(target)
            if (expiresAt != null) {
                scheduleExpiryRecheck(expiresAt, target)
            } else if (event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED &&
                target == activePackage) {
                // Back on a blocked APP with no pass, and only content events
                // to say so. If its pass ran out while the shade or the other
                // split-screen pane had focus, the cut-off found nothing of
                // ours in front and stood down — and Instagram, one long
                // activity, may never send the window-state change the gate
                // below waits for. So gate it here, through the same path the
                // expiry timer takes (part rules and all). Once per return:
                // the mark below stops the next content event asking again,
                // the coach coming up clears it, and CoachingActivity's
                // onNewIntent drops a repeat for the same target. A window
                // state change is left to the gate below, so it is not raised
                // twice; a browser is left to checkWebsiteBlock, whose
                // hand-off wait (APP_HANDOFF_WAIT_MS) this must not jump.
                recheckForeground()
                expiryArmedFor = target
            } else {
                // Marked even when there is no live pass, so a gated target
                // is not re-read from prefs on every content event; a grant
                // arrives with a window-state change of its own, which
                // schedules the timer.
                expiryArmedFor = target
            }
        }
    }

    override fun onInterrupt() {
        Log.d(TAG, "Accessibility Service Interrupted")
        ServiceHealth.recordEvent(this, "service interrupted")
        tabCoverOverlay.hide()
    }

    // adb shell dumpsys activity service uk.co.maybeitssoftware.intention/.IntentionAccessibilityService
    // Only answers while the service is up; a stopped one is reported from the
    // app's own "Blocking has stopped" screen, which shares the same text.
    override fun dump(fd: java.io.FileDescriptor?, writer: java.io.PrintWriter, args: Array<out String>?) {
        writer.println(ServiceHealth.report(this))
        writer.println("Last foreground package: $lastForegroundPackage")
        writer.println("Last active package/target: $lastActivePackage -> $lastActiveTarget")
        writer.println("Last seen hosts: $lastSeenHost")
        writer.println("Hosts awaiting a fresh check: $hostRecheck")
        writer.println("Expiry recheck armed for: $expiryArmedFor")
        writer.println("Tab cover: ${tabCoverOverlay.dumpSummary()}")
        writer.flush()
    }

    // Called by CoachingActivity when the user dismisses the coach for a
    // website without granting a pass, so the still-open blocked tab doesn't
    // immediately re-trigger the coach the next time this browser is checked.
    // `divertedAway` says whether we managed to open a blank tab over it, which
    // is a much shorter grace — see the two constants above.
    fun recordDismissal(browserPackage: String, domain: String, divertedAway: Boolean) {
        val grace = if (divertedAway) DIVERTED_GRACE_MS else DISMISS_DEBOUNCE_MS
        dismissedUntil["$browserPackage|$domain"] = System.currentTimeMillis() + grace
    }

    private fun isDismissed(browserPackage: String, domain: String): Boolean {
        val until = dismissedUntil["$browserPackage|$domain"] ?: return false
        return System.currentTimeMillis() < until
    }

    // A dismissal that ran out while the browser stayed on the same host. The
    // gate only fires on a host change, so without this a decline that could
    // not divert the tab (a browser with no blank-page handler) left the site
    // open for as long as the user stayed on it. True once per dismissal.
    private fun dismissalLapsed(browserPackage: String, domain: String): Boolean {
        val key = "$browserPackage|$domain"
        val until = dismissedUntil[key] ?: return false
        if (System.currentTimeMillis() < until) return false
        dismissedUntil.remove(key)
        return true
    }

    // Once this browser is seen showing anything but the blocked site, the
    // dismissal has done its job. Dropping it here — rather than waiting the
    // full grace period out — is what stops "decline, then close the blank tab"
    // from being a free pass back onto the site.
    private fun clearDismissals(browserPackage: String) {
        if (dismissedUntil.isEmpty()) return
        dismissedUntil.keys.removeAll { it.startsWith("$browserPackage|") }
    }

    private fun checkWebsiteBlock(event: AccessibilityEvent, packageName: String, urlBarIds: List<String>) {
        // elapsedRealtime: a throttle stamped in wall time is one winding the
        // clock back pushes into the future, silencing this browser for hours.
        val now = SystemClock.elapsedRealtime()
        val lastCheck = lastContentCheckAt[packageName] ?: 0L
        if (now - lastCheck < CONTENT_CHECK_THROTTLE_MS) return

        val root = rootInActiveWindow ?: getRootFromEvent(event) ?: return
        val urlText = findBrowserUrlText(root, packageName, urlBarIds) ?: return
        lastContentCheckAt[packageName] = now
        if (isBlankPage(urlText)) {
            onBrowserLeftBlockedSite(packageName)
            return
        }
        val host = extractHost(urlText) ?: return
        val hostChanged = hostRecheck.remove(packageName) or (lastSeenHost[packageName] != host)
        lastSeenHost[packageName] = host

        val matchedDomain = findBlockedDomain(host)
        if (matchedDomain == null) {
            clearDismissals(packageName)
            return
        }
        val expiresAt = sessionExpiresAt(matchedDomain)
        if (expiresAt != null && PassScope.covers(liveScope(matchedDomain), urlText) == false &&
            !isDismissed(packageName, matchedDomain)) {
            // A pinned pass (one account, one video) and the address bar now
            // shows somewhere else on the site: that is outside what the pass
            // was for. Only a clear "elsewhere" counts — a host-only bar
            // cannot be judged and leaves the pass alone (PassScope).
            Log.d(TAG, "Left the page the pass on $matchedDomain was pinned to. Launching Coach!")
            launchCoachingOverlay(matchedDomain, isApp = false, label = matchedDomain, browserPackage = packageName)
        } else if (expiresAt != null) {
            // Keep an expiry re-check armed while the user stays on the site,
            // since no further host change will trigger a check.
            scheduleExpiryRecheck(expiresAt)
        } else if ((hostChanged || dismissalLapsed(packageName, matchedDomain)) &&
            !isDismissed(packageName, matchedDomain)) {
            if (linkedAppInstalled(matchedDomain)) {
                Log.d(TAG, "Website is blocked: $host (matched $matchedDomain). Waiting for a hand-off to its app.")
                gateSiteAfterHandoff(matchedDomain, packageName)
            } else {
                Log.d(TAG, "Website is blocked: $host (matched $matchedDomain), no active session. Launching Coach!")
                launchCoachingOverlay(matchedDomain, isApp = false, label = matchedDomain, browserPackage = packageName)
            }
        }
    }

    private fun linkedAppInstalled(domain: String): Boolean {
        val app = LinkedServices.appForSite(domain) ?: return false
        return try {
            packageManager.getApplicationInfo(app, 0).enabled
        } catch (e: Exception) {
            false
        }
    }

    // See APP_HANDOFF_WAIT_MS. When the wait is over the gate goes up only if
    // the browser is still in front and still on the site: if the link went to
    // the app, the app's own window change has already been dealt with — and
    // gated, unless a pass for either covers it. Coming back to the browser
    // later is a window change of its own, which drops the host dedupe and so
    // evaluates the tab afresh; nothing is lost by standing down here.
    private fun gateSiteAfterHandoff(domain: String, browserPackage: String) {
        cancelPendingSiteGate()
        val gate = Runnable {
            pendingSiteGate = null
            val root = rootInActiveWindow
            if (root?.packageName?.toString() != browserPackage) return@Runnable
            val urlBarIds = BROWSER_URL_BAR_IDS[browserPackage] ?: return@Runnable
            // An unreadable bar (hidden while scrolling) is still the page it
            // was: fail closed on the last host rather than letting it through.
            val host = findBrowserUrlText(root, browserPackage, urlBarIds)
                ?.let { if (isBlankPage(it)) return@Runnable else extractHost(it) }
                ?: lastSeenHost[browserPackage]
                ?: return@Runnable
            if (findBlockedDomain(host) != domain) return@Runnable
            if (sessionExpiresAt(domain) != null || isDismissed(browserPackage, domain)) return@Runnable
            Log.d(TAG, "$domain stayed in $browserPackage after the hand-off wait. Launching Coach!")
            launchCoachingOverlay(domain, isApp = false, label = domain, browserPackage = browserPackage)
        }
        pendingSiteGate = gate
        handler.postDelayed(gate, APP_HANDOFF_WAIT_MS)
    }

    private fun cancelPendingSiteGate() {
        pendingSiteGate?.let { handler.removeCallbacks(it) }
        pendingSiteGate = null
    }

    // The coach covering a playing video looks, to the player, like a
    // background switch, so the video pops into picture-in-picture on top of
    // the gate. CoachingActivity freezes it by holding audio focus while the
    // gate is up — but nothing stops the user tapping play in the leftover
    // PiP window afterwards and watching on with no session and no tracking.
    // Android has no API to dismiss another app's PiP window, so the
    // effective equivalent is a pause dispatched at whatever is playing
    // whenever a blocked, session-less package is caught in one.
    //
    // The media-key route is deliberately blunt (it hits the ACTIVE session,
    // which is not provably the PiP app without Notification Access), so two
    // guards keep it from harassing innocent audio: it only fires while
    // something is actually playing, and only once per playback burst —
    // re-armed when the audio stops — so every tap of play in the PiP is
    // answered with a pause, while unrelated music next to a parked PiP
    // window costs at most one wrongly-eaten pause per resume.
    private fun checkPipBypass() {
        // elapsedRealtime, not the wall clock: winding the clock back must
        // not be a way to switch this check off.
        val now = SystemClock.elapsedRealtime()
        if (now - lastPipScanAt < PIP_SCAN_INTERVAL_MS) return
        lastPipScanAt = now
        if (now - lastPipPauseAt < PIP_PAUSE_THROTTLE_MS) return

        val pipPackages = windows
            .filter { it.isInPictureInPictureMode }
            .mapNotNull { it.root?.packageName?.toString() }
        if (pipPackages.isEmpty()) {
            // Every PiP window is gone; the next appearance earns a fresh pause.
            pipPausedOnce.clear()
            return
        }

        // A browser in PiP is a blocked SITE still playing (youtube.com went
        // fullscreen, the coach covered it, Chrome shrank it to a window). The
        // PiP window has no address bar to read, so the site is the last host
        // this browser showed — which is the page it was on when it shrank.
        val offender = pipPackages.firstOrNull {
            it != packageName && (
                (isAppBlocked(it) && sessionExpiresAt(it) == null) ||
                (BROWSER_URL_BAR_IDS.containsKey(it) && lastSeenHost[it]
                    ?.let { host -> findBlockedDomain(host) }
                    ?.let { domain -> sessionExpiresAt(domain) == null } == true)
            )
        } ?: return

        val audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        if (!audioManager.isMusicActive) {
            // Nothing is playing: the pause landed, or the user stopped it
            // themselves. Re-arm so the next tap of play with this PiP still
            // on screen gets paused again — otherwise one pause per
            // appearance would make "tap play twice" the workaround.
            pipPausedOnce.remove(offender)
            return
        }
        if (offender in pipPausedOnce) return

        lastPipPauseAt = now
        pipPausedOnce.add(offender)
        Log.d(TAG, "Blocked $offender playing in PiP without a session — pausing playback")
        // KEYCODE_MEDIA_PAUSE, not PLAY_PAUSE: idempotent, so a mis-aimed
        // dispatch can pause something but never start it.
        audioManager.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PAUSE))
        audioManager.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_MEDIA_PAUSE))
    }

    // Re-evaluates whatever is currently in the foreground, independent of
    // accessibility events. Called when a session expiry timer or the native
    // check-in alarm fires, so the user is cut off mid-use instead of only on
    // the next app switch or navigation.
    fun recheckForeground() {
        cancelExpiryRecheck()
        if (!A11yConsent.serviceAllowed(this)) {
            tabCoverOverlay.hide()
            return
        }
        tabCoverOverlay.recheck()
        // Whatever the last event concluded is stale now; the next one looks.
        lastActivePackage = null
        val root = rootInActiveWindow
        val foreground = root?.packageName?.toString() ?: lastForegroundPackage
        // Expiry is the pass timer's most important moment. This runs when a
        // pass runs out — from the alarm or from the in-process re-check — and
        // again once one has been ended early, and the badge has to go in both
        // cases; a live pass that is merely still running re-renders instead.
        val target = foregroundTarget(foreground, root)
        // Hosts were deduped while the pass was live; an expiry needs a fresh
        // check. The hosts themselves stay: they are what a hidden address
        // bar falls back to (see hostRecheck).
        hostRecheck.addAll(lastSeenHost.keys)
        ForegroundPass.sync(applicationContext, target)
        SessionOverlay.sync(applicationContext, target)
        if (target != null) sessionExpiresAt(target)?.let { scheduleExpiryRecheck(it) }

        val packageName = foreground ?: return
        if (packageName == this.packageName) return

        if (isAppBlocked(packageName)) {
            val expiresAt = sessionExpiresAt(packageName)
            if (expiresAt == null) {
                // The same part check as the foreground path. This one is
                // driven by a timer rather than an event, so it happens once
                // when a pass runs out — it is not the per-event walk the
                // bound in AppParts exists to prevent — and skipping it would
                // mean a pass expiring while the user is in their DMs gates
                // them out of a section their rule never covered.
                val verdict = AppParts.verdictForApp(this, packageName) { root }
                if (verdict.gated) {
                    Log.d(TAG, "Session expired while $packageName in foreground. Launching Coach!")
                    launchCoachingOverlay(
                        packageName,
                        isApp = true,
                        label = getAppLabel(packageName),
                        mode = if (justExpired(packageName)) MODE_CHECKIN else MODE_GATE,
                        partNotice = partNoticeFor(verdict)
                    )
                }
            } else {
                scheduleExpiryRecheck(expiresAt)
            }
            return
        }

        val urlBarIds = BROWSER_URL_BAR_IDS[packageName] ?: return
        val urlText = root?.let { findBrowserUrlText(it, packageName, urlBarIds) }
        val host = if (urlText != null) {
            if (isBlankPage(urlText)) {
                onBrowserLeftBlockedSite(packageName)
                return
            }
            extractHost(urlText) ?: return
        } else if (root?.packageName?.toString() == packageName) {
            // The browser is in front but its address bar cannot be read —
            // Chrome slides it away while the page scrolls down, and keeps it
            // away for as long as the user keeps scrolling. This is the one
            // moment the pass runs out, so waiting for the bar to come back
            // would let them scroll on until they happen to scroll up. Fall
            // back to the host it last showed, as foregroundTarget does to
            // keep the pass charging: the page cannot have changed host
            // without the bar reappearing on the way.
            lastSeenHost[packageName] ?: return
        } else {
            return
        }
        lastSeenHost[packageName] = host
        hostRecheck.remove(packageName)
        val matchedDomain = findBlockedDomain(host)
        if (matchedDomain == null) {
            clearDismissals(packageName)
            return
        }
        val expiresAt = sessionExpiresAt(matchedDomain)
        if (expiresAt == null && !isDismissed(packageName, matchedDomain)) {
            Log.d(TAG, "Session expired while $host in foreground. Launching Coach!")
            launchCoachingOverlay(
                matchedDomain,
                isApp = false,
                label = matchedDomain,
                browserPackage = packageName,
                mode = if (justExpired(matchedDomain)) MODE_CHECKIN else MODE_GATE
            )
        } else if (expiresAt != null) {
            scheduleExpiryRecheck(expiresAt)
        }
    }

    private fun cancelExpiryRecheck() {
        handler.removeCallbacks(expiryRecheck)
        expiryArmedFor = null
    }

    private fun scheduleExpiryRecheck(expiresAt: Long, target: String? = null) {
        val delay = (expiresAt - System.currentTimeMillis()).coerceAtLeast(0L) + EXPIRY_RECHECK_BUFFER_MS
        handler.removeCallbacks(expiryRecheck)
        handler.postDelayed(expiryRecheck, delay)
        expiryArmedFor = target
    }

    private fun foregroundTarget(packageName: String?, root: AccessibilityNodeInfo?): String? {
        if (packageName == null || packageName == this.packageName) return null
        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (!power.isInteractive) return null
        if (isAppBlocked(packageName)) return packageName
        val urlIds = BROWSER_URL_BAR_IDS[packageName] ?: return null
        val url = root?.let { findBrowserUrlText(it, packageName, urlIds) }
        // Editing an address does not change the loaded page. Keep its pass
        // until a committed URL appears or the browser leaves the foreground.
        // "The browser is still in front" is the active window's own package
        // when there is one: lastForegroundPackage follows window-state events
        // from anything, and a heads-up notification or the keyboard taking
        // that slot must not read as leaving the site.
        val stillInFront = root?.packageName?.toString() == packageName || lastForegroundPackage == packageName
        val host = if (url == null && stillInFront) {
            lastSeenHost[packageName]
        } else url?.let { extractHost(it) }
        return host?.let { findBlockedDomain(it) }
    }

    // Raw URL-bar text, or null when no URL bar could be read at all (the
    // toolbar is mid-animation, hidden while scrolling, a browser update
    // renamed the view ID…). An empty string is not the same thing: it means
    // the bar is there and showing nothing, i.e. a blank/new tab.
    private fun findBrowserUrlText(root: AccessibilityNodeInfo, packageName: String, urlBarIds: List<String>): String? {
        val bars = urlBarIds.flatMap { idName ->
            root.findAccessibilityNodeInfosByViewId("$packageName:id/$idName") ?: emptyList()
        }
        // Some browsers expose both a display label and an edit field. Check
        // every field before taking text from either one, so autocomplete in
        // the second field cannot be mistaken for a loaded URL in the first.
        if (bars.any { it.isFocused && it.isEditable }) return null
        var sawEmptyBar = false
        for (node in bars) {
            val text = node.text?.toString()
            if (!text.isNullOrBlank()) return text
            sawEmptyBar = true
        }
        return if (sawEmptyBar) "" else null
    }

    // A blank/new tab or an internal about: page — definitively not a blocked
    // site, unlike an unreadable URL bar. This is what the tab we open on
    // dismissal looks like once it has actually loaded.
    private fun isBlankPage(urlText: String): Boolean {
        val text = urlText.trim().lowercase()
        return text.isEmpty() || text.startsWith("about:")
    }

    // Forget both the dismissal grace and the last-host dedupe for this
    // browser, so whatever it navigates to next is evaluated from scratch —
    // including a return to the blocked tab that is still open behind this one.
    private fun onBrowserLeftBlockedSite(packageName: String) {
        lastSeenHost.remove(packageName)
        clearDismissals(packageName)
    }

    private fun getRootFromEvent(event: AccessibilityEvent): AccessibilityNodeInfo? {
        var node = event.source ?: return null
        var parent = node.parent
        while (parent != null) {
            node = parent
            parent = node.parent
        }
        return node
    }

    private fun extractHost(raw: String): String? {
        var text = raw.trim()
        if (text.isEmpty()) return null
        val schemeIdx = text.indexOf("://")
        if (schemeIdx != -1) text = text.substring(schemeIdx + 3)
        val cutIdx = text.indexOfFirst { it == '/' || it == '?' || it == '#' || it == ' ' }
        if (cutIdx != -1) text = text.substring(0, cutIdx)
        text = text.lowercase()
        return text.takeIf { it.contains(".") }
    }

    // blockedDomains/blockedApps are JSON arrays in prefs; SharedState parses
    // each once per stored value rather than once per accessibility event.
    private fun findBlockedDomain(host: String): String? {
        val blocked = SharedState.blockedDomains(this)
        val matched = blocked.firstOrNull { d -> host == d || host.endsWith(".$d") }
        if (isFocusWorkBlockingTarget(host, isApp = false, blockedDomains = blocked)) {
            return matched ?: host
        }
        if (matched == null) return null
        return matched.takeIf { isScheduleActiveForTarget(it) }
    }

    private fun isAppBlocked(packageName: String): Boolean {
        val blocked = SharedState.blockedApps(this)
        if (packageName !in blocked) return false
        if (isFocusWorkBlockingTarget(packageName, isApp = true, blockedApps = blocked)) return true
        return isScheduleActiveForTarget(packageName)
    }

    private fun isFocusWorkBlockingTarget(
        target: String,
        isApp: Boolean,
        blockedDomains: List<String> = emptyList(),
        blockedApps: Set<String> = emptySet()
    ): Boolean {
        val focus = SharedState.focusSession(this) ?: return false
        if (!focus.optBoolean("active", false)) return false
        val now = System.currentTimeMillis()
        var endsAt = focus.optLong("endsAt", 0L)
        if (endsAt <= 0L) return false
        val kind = focus.optString("kind", "timer")
        var phase = if (kind == "pomodoro" && focus.optString("phase", "work") == "break") "break" else "work"
        if (now >= endsAt) {
            if (kind != "pomodoro") return false
            val workMs = focus.optInt("workMinutes", 25).coerceIn(5, 120) * 60_000L
            val breakMs = focus.optInt("breakMinutes", 5).coerceIn(1, 30) * 60_000L
            val rounds = focus.optInt("rounds", 4).coerceIn(1, 12)
            var currentRound = focus.optInt("currentRound", 1).coerceIn(1, rounds)
            var guard = 0
            while (now >= endsAt && guard++ < rounds * 3) {
                if (phase == "work") {
                    if (currentRound >= rounds) return false
                    phase = "break"
                    endsAt += breakMs
                } else {
                    currentRound += 1
                    phase = "work"
                    endsAt += workMs
                }
            }
            if (now >= endsAt) return false
        }
        if (phase != "work") return false
        val allowedArr = focus.optJSONArray("allowedDomains")
        val lower = target.lowercase().trimEnd('.')
        if (allowedArr != null) {
            for (i in 0 until allowedArr.length()) {
                val allowed = allowedArr.optString(i, "").lowercase().trimEnd('.')
                if (allowed.isNotEmpty() && (lower == allowed || (!isApp && lower.endsWith(".$allowed")))) {
                    return false
                }
            }
        }
        if (isApp) return target in blockedApps
        if (lower == "localhost" || lower == "127.0.0.1" || lower.endsWith(".localhost") || lower.endsWith(".local")) {
            return false
        }
        val mode = focus.optString("mode", "blocklist")
        if (mode == "allowlist") return true
        return blockedDomains.any { d -> lower == d || lower.endsWith(".$d") }
    }

    // Evaluates the optional per-target `schedule` object in domainLimits /
    // appLimits (cached in SharedState) against local wall time, supporting
    // both legacy single-window and P1.7 multi-window per-weekday schedules.
    private fun isScheduleActiveForTarget(target: String): Boolean {
        return try {
            val entry = SharedState.domainLimits(this).optJSONObject(target)
                ?: SharedState.appLimits(this).optJSONObject(target)
                ?: return true
            val sched = entry.optJSONObject("schedule") ?: return true
            val cal = java.util.Calendar.getInstance()
            // JS Date.getDay(): 0=Sun .. 6=Sat; Calendar.DAY_OF_WEEK: 1=Sun .. 7=Sat.
            val dow = cal.get(java.util.Calendar.DAY_OF_WEEK) - 1
            val mins = cal.get(java.util.Calendar.HOUR_OF_DAY) * 60 + cal.get(java.util.Calendar.MINUTE)
            ScheduleEvaluator.isScheduleActive(sched, dow, mins)
        } catch (e: Exception) {
            // Fail closed on unreadable schedule so a malformed rule never silently unblocks.
            true
        }
    }

    // Returns the latest future expiration time of any active session for
    // this app/domain, or null if there is no unexpired session.
    // The scope of the newest unbanked pass for this site, or null for a
    // whole-site pass (or none).
    private fun liveScope(key: String): org.json.JSONObject? {
        return try {
            val json = SharedState.activeSessions(this)
            var best: org.json.JSONObject? = null
            var bestStart = -1L
            val keys = json.keys()
            while (keys.hasNext()) {
                val sessionKey = keys.next()
                val session = json.optJSONObject(sessionKey) ?: continue
                if (StudyPlayerLink.isInAppPlayerSession(sessionKey, session)) continue
                if (!session.isNull("endedAt")) continue
                if (!LinkedServices.sameService(session.optString("domain"), key)) continue
                val start = session.optLong("startTime", 0L)
                if (start > bestStart) {
                    bestStart = start
                    best = session.optJSONObject("scope")
                }
            }
            best
        } catch (e: Exception) {
            null
        }
    }

    private fun sessionExpiresAt(key: String): Long? {
        val isApp = key in SharedState.blockedApps(this)
        if (isFocusWorkBlockingTarget(
                key,
                isApp = isApp,
                blockedDomains = SharedState.blockedDomains(this),
                blockedApps = SharedState.blockedApps(this)
            )
        ) {
            return null
        }
        val latest = latestSessionExpiry(key) ?: return null
        return latest.takeIf { System.currentTimeMillis() < it }
    }

    // Latest expiration among this app/domain's sessions, whether or not it has
    // passed. Sessions the background JS has already banked stay in storage
    // (their reason feeds the check-in prompt), so "expired" and "never had
    // one" have to be told apart — see justExpired.
    private fun latestSessionExpiry(key: String): Long? {
        var latest: Long? = null
        try {
            // activeSessions is a JSON object keyed "tab:<id>:<domain>" in the
            // browser extensions, or "target:<domain|package>" on Android/iOS,
            // which have no tabs. This loop matches on each session's own
            // `domain` field rather than parsing keys, so it is unaffected by
            // the key format -- keep it that way.
            // {"target:instagram.com": {"domain": "instagram.com", "startTime": 12345, "intervalMinutes": 10}}
            // Parsed once per stored value and shared — read it, never write it.
            val json = SharedState.activeSessions(this)
            val keys = json.keys()
            while (keys.hasNext()) {
                val sessionKey = keys.next()
                val session = json.getJSONObject(sessionKey)
                if (StudyPlayerLink.isInAppPlayerSession(sessionKey, session)) continue
                val domain = session.optString("domain")
                // A site and its app share a pass — see LinkedServices.
                if (LinkedServices.sameService(domain, key)) {
                    val startTime = session.optLong("startTime", 0)
                    val intervalMinutes = session.optLong("intervalMinutes", 0)
                    val paused = session.optLong("pausedDurationMs", 0L)
                    val pausedAt = session.optLong("pausedAt", 0L)
                    val now = System.currentTimeMillis()
                    // Time away is not charged, so a paused pass's deadline
                    // moves with the clock — until the leave grace runs out,
                    // at which point the pass ended when the grace did.
                    val foregroundExpiry = when {
                        PassClock.leftTooLong(pausedAt, now) -> pausedAt + PassClock.LEAVE_GRACE_MS
                        pausedAt > 0L -> PassClock.expiresAt(startTime, intervalMinutes, paused) +
                            (now - pausedAt).coerceAtLeast(0L)
                        else -> PassClock.expiresAt(startTime, intervalMinutes, paused)
                    }
                    val wallExpiresAt = session.optLong("wallExpiresAt", 0L)
                    val expirationTime = if (wallExpiresAt > 0L) minOf(foregroundExpiry, wallExpiresAt)
                        else foregroundExpiry
                    if (expirationTime > (latest ?: 0L)) {
                        latest = expirationTime
                    }
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error checking active sessions: ", e)
        }
        return latest
    }

    // True when a session for this target ran out just now, rather than there
    // never having been one — the difference between the coach opening with
    // "your time is up" and opening with "what are you here for?". Bounded so
    // a session from hours ago doesn't resurface as a stale check-in.
    private fun justExpired(key: String): Boolean {
        val expiry = latestSessionExpiry(key) ?: return false
        val sinceExpiry = System.currentTimeMillis() - expiry
        return sinceExpiry in 0..CHECKIN_WINDOW_MS
    }

    // =======================================================================
    // LEAVING: THE ONE QUESTION THIS SERVICE ANSWERS ABOUT SETTINGS
    // =======================================================================

    /**
     * "Is Settings showing Intention's own App info page, or the Accessibility
     * entry for this service?" — and if so, open the leaving conversation over
     * the top of it. Returns whether it launched, which is the caller's cue to
     * stop evaluating a window that is no longer in front.
     *
     * The order of the two checks is the whole performance story. This runs on
     * every window state change inside Settings, and only the second of them
     * crosses into another app's process:
     *
     *   1. the stored leaving policy (LeavePolicy), which is a
     *      SharedPreferences read the OS has already cached in this process —
     *      and which is where BOTH floors now live, so a restart of this
     *      service cannot wipe them;
     *   2. the bounded walk.
     *
     * So the walk only happens on a screen change we would actually act on.
     *
     * What is NOT here: the uninstall confirmation dialog. That dialog belongs
     * to the package installer, not to Settings, and it is deliberately left
     * alone twice over — a user who has already tapped Uninstall and is
     * looking at the system's own "are you sure" has made the decision, and
     * interrupting it is the fighting-for-control shape this whole feature
     * refuses; and it is the very dialog our own WebAppInterface.requestUninstall()
     * raises at the end of the conversation, so interposing on it would mean
     * interposing on our own completion.
     */
    private fun checkRemovalSurface(event: AccessibilityEvent): Boolean {
        val now = System.currentTimeMillis()
        if (!leaveInterposeAllowed(now)) return false

        val root = rootInActiveWindow ?: getRootFromEvent(event) ?: return false
        if (!isRemovalSurface(root)) return false

        // Spent BEFORE the launch, and durably: the ten-minute debounce and
        // the fifteen-minute stand-down both. A launch that throws still pays
        // for the show — an activity we could not start is not a reason to try
        // again on the next window change — and a dismissal with Back, which
        // this process never hears about, has already been paid for. See the
        // head of LeavePolicy.kt.
        LeavePolicy.recordInterposition(this, now)
        launchLeavingFlow()
        return true
    }

    /**
     * The bounded walk. Breadth-first, capped at REMOVAL_WALK_MAX_NODES
     * handles and REMOVAL_WALK_MAX_DEPTH levels, over the visible nodes only.
     *
     * WHICH shapes count is RemovalSurfaceMatcher's, and its head is where the
     * reasoning lives — including why an earlier version of this method
     * matched every row of Settings -> Accessibility, and what that did to a
     * user who had gone there for a screen reader. All this method does is
     * feed it nodes and stop early when it has an answer.
     */
    private fun isRemovalSurface(root: AccessibilityNodeInfo): Boolean {
        val matcher = RemovalSurfaceMatcher(
            appLabel = getString(R.string.app_name),
            serviceLabel = getString(R.string.accessibility_service_label),
            serviceDescription = getString(R.string.accessibility_service_description)
        )
        var obtained = 1
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        queue.addLast(root to 0)

        while (queue.isNotEmpty()) {
            val (node, depth) = queue.removeFirst()
            if (node.isVisibleToUser &&
                matcher.observe(node.text?.toString(), node.viewIdResourceName)
            ) {
                return true
            }

            if (depth >= REMOVAL_WALK_MAX_DEPTH) continue
            val childCount = node.childCount
            for (i in 0 until childCount) {
                if (obtained >= REMOVAL_WALK_MAX_NODES) break
                val child = try { node.getChild(i) } catch (e: Exception) { null } ?: continue
                obtained++
                queue.addLast(child to depth + 1)
            }
        }
        return matcher.matched
    }

    /**
     * Every reason Intention stays quiet, read out of the same stored state
     * the browser build reads. The policy itself is LeavePolicy's; this is the
     * one-line call site kept so the ordering comment above has something to
     * point at.
     */
    private fun leaveInterposeAllowed(now: Long): Boolean = LeavePolicy.allows(this, now)

    // Our own activity, over the top, dismissible. MainActivity is singleTask,
    // so an instance already in the back stack is handed this through
    // onNewIntent rather than a second copy being built, and EXTRA_LEAVE takes
    // its WebView to options.html?leave=1 — the same address the browser
    // build's tab interposition opens, running the same conversation. One
    // flow, two entry points.
    private fun launchLeavingFlow() {
        Log.d(TAG, "Settings is showing Intention's own page — opening the leaving conversation")
        try {
            startActivity(
                Intent(this, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                    putExtra(MainActivity.EXTRA_LEAVE, true)
                }
            )
        } catch (e: Exception) {
            Log.e(TAG, "Could not open the leaving conversation: ", e)
        }
    }

    /**
     * Which admission, if any, the gate has to carry.
     *
     * A part rule that could not be carried out blocks the WHOLE app, which
     * from the user's side is a rule they wrote being ignored. The miss
     * counter already records it, but that card is inside the app they are
     * pointedly not opening; this is how the same fact reaches them at the
     * only moment it is actually on their mind. Null for every ordinary
     * block, so the coach is unchanged for everyone whose rules are working
     * and for every target with no part rule at all.
     */
    private fun partNoticeFor(verdict: AppParts.PartVerdict): String? = when {
        !verdict.degraded -> null
        verdict.refused -> CoachingActivity.PART_NOTICE_REFUSED
        else -> CoachingActivity.PART_NOTICE_UNRESOLVED
    }

    private fun launchCoachingOverlay(
        key: String,
        isApp: Boolean,
        label: String,
        browserPackage: String? = null,
        mode: String = MODE_GATE,
        partNotice: String? = null
    ) {
        // What is on screen, read now — the last moment it is still the app or
        // page rather than the coach — only when A11yConsent.screenTextAllowed
        // is true (checked in captureScreen before touching rootInActiveWindow).
        // See ScreenReader for what it skips.
        val screen = captureScreen(key, isApp, browserPackage)
        val intent = Intent(this, CoachingActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            if (screen != null) putExtra(CoachingActivity.EXTRA_SCREEN, screen)
            putExtra("domain", key)
            putExtra("isApp", isApp)
            putExtra("appLabel", label)
            putExtra("browserPackage", browserPackage)
            putExtra("mode", mode)
            putExtra(CoachingActivity.EXTRA_PART_NOTICE, partNotice)
        }
        startActivity(intent)
    }

    private fun captureScreen(key: String, isApp: Boolean, browserPackage: String?): String? {
        if (!A11yConsent.screenTextAllowed(this)) return null
        return try {
            val root = rootInActiveWindow ?: return null
            val pkg = root.packageName?.toString() ?: return null
            val snapshot = if (isApp) {
                if (pkg != key) return null
                ScreenReader.readApp(root, pkg)
            } else {
                if (browserPackage == null || pkg != browserPackage) return null
                val urlIds = BROWSER_URL_BAR_IDS[pkg] ?: return null
                ScreenReader.readBrowser(root, findBrowserUrlText(root, pkg, urlIds))
            }
            if (snapshot.isEmpty()) null else snapshot.toJson()
        } catch (e: Exception) {
            Log.w(TAG, "Could not read the screen for the coach", e)
            null
        }
    }

    private fun getAppLabel(packageName: String): String {
        return try {
            val info = packageManager.getApplicationInfo(packageName, 0)
            packageManager.getApplicationLabel(info).toString()
        } catch (e: Exception) {
            packageName
        }
    }
}
