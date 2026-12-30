package uk.co.maybeitssoftware.intention

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.SharedPreferences
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.DisplayMetrics
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo

/**
 * Draws and removes the opaque, touch-swallowing `TYPE_ACCESSIBILITY_OVERLAY`
 * tab cover for YouTube Shorts / Instagram Reels on Android.
 *
 * All matching and show/remove decisions live in pure Kotlin in [TabCovers].
 * This class only adapts Android's window/node APIs, throttles events, and
 * owns the single overlay [View]. It never performs actions in other apps and
 * reads nothing unless [A11yConsent.serviceAllowed] is true and at least one
 * tab cover is opted into.
 */
class TabCoverOverlay(private val service: AccessibilityService) {

    companion object {
        private const val TAG = "TabCoverOverlay"
        private const val CONSENT_PREFS = "a11y_consent"
        private const val CONTENT_THROTTLE_SHOWING_MS = 150L
        private const val CONTENT_THROTTLE_HIDDEN_MS = 250L
        private val SETTLE_DELAYS_MS = longArrayOf(150L, 450L)
    }

    private val handler = Handler(Looper.getMainLooper())
    private val windowManager: WindowManager? by lazy {
        try {
            service.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        } catch (e: Exception) {
            Log.w(TAG, "Could not obtain WindowManager", e)
            null
        }
    }

    private var overlayView: View? = null
    private var shownPackage: String? = null
    private var shownBounds: TabCovers.ScreenRect? = null
    private var shownColor: Int? = null

    private var lastEvaluateAt = 0L
    private var trailingScheduled = false
    private val trailingEval = Runnable {
        trailingScheduled = false
        evaluateNow()
    }
    private val settleRunnables = mutableListOf<Runnable>()

    private var listenersRegistered = false
    private val sharedPrefsListener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == null || key == "appLimits" || key == "blockedApps") {
            onMain { evaluateNow() }
        }
    }
    private val consentPrefsListener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
        onMain { evaluateNow() }
    }

    fun start() {
        registerPrefListeners()
        onMain { evaluateNow() }
    }

    fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (!A11yConsent.serviceAllowed(service)) {
            hide()
            return
        }
        val enabled = TabCovers.enabledPackages(service)
        if (enabled.isEmpty()) {
            hide()
            return
        }

        val type = event.eventType
        if (type != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            type != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED &&
            type != AccessibilityEvent.TYPE_WINDOWS_CHANGED
        ) {
            return
        }

        val eventPkg = event.packageName?.toString()

        // Window-state and window-stack changes (app switch, keyboard open/close,
        // notification shade, dialog, rotation) are evaluated immediately so a
        // stray cover is removed on the very first frame.
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
            type == AccessibilityEvent.TYPE_WINDOWS_CHANGED
        ) {
            cancelScheduled()
            evaluateNow()
            if (shownPackage != null || (eventPkg != null && eventPkg in enabled)) {
                scheduleSettleChecks()
            }
            return
        }

        // TYPE_WINDOW_CONTENT_CHANGED: if we are showing a cover and a different
        // non-SystemUI app emits content, evaluate immediately so we never wait
        // behind a throttle when leaving the covered app.
        if (shownPackage != null && eventPkg != null &&
            eventPkg != shownPackage && eventPkg != "com.android.systemui"
        ) {
            cancelScheduled()
            evaluateNow()
            return
        }

        // Skip content events from unrelated packages when no cover is active.
        if (shownPackage == null && eventPkg != null && eventPkg !in enabled) {
            return
        }

        val throttleMs = if (shownPackage != null) {
            CONTENT_THROTTLE_SHOWING_MS
        } else {
            CONTENT_THROTTLE_HIDDEN_MS
        }
        val now = SystemClock.elapsedRealtime()
        val elapsed = now - lastEvaluateAt
        if (elapsed >= throttleMs) {
            cancelTrailing()
            evaluateNow()
        } else if (!trailingScheduled) {
            trailingScheduled = true
            handler.postDelayed(trailingEval, (throttleMs - elapsed).coerceAtLeast(1L))
        }
    }

    fun onConfigurationChanged() {
        onMain {
            // Remove immediately so old-orientation bounds never sit over a
            // rotated layout, then let the rotated window settle.
            hideView()
            cancelScheduled()
            if (A11yConsent.serviceAllowed(service) && TabCovers.enabledPackages(service).isNotEmpty()) {
                evaluateNow()
                scheduleSettleChecks()
            }
        }
    }

    fun recheck() {
        onMain {
            cancelScheduled()
            evaluateNow()
        }
    }

    fun hide() {
        onMain {
            cancelScheduled()
            hideView()
        }
    }

    fun destroy() {
        unregisterPrefListeners()
        hide()
    }

    fun dumpSummary(): String =
        if (overlayView != null) {
            "showing for $shownPackage at $shownBounds color=#${Integer.toHexString(shownColor ?: 0)}"
        } else {
            "hidden"
        }

    // ---- Evaluation --------------------------------------------------------

    private fun evaluateNow() {
        lastEvaluateAt = SystemClock.elapsedRealtime()

        if (!A11yConsent.serviceAllowed(service)) {
            hideView()
            return
        }
        val enabled = TabCovers.enabledPackages(service)
        if (enabled.isEmpty()) {
            hideView()
            return
        }

        val power = service.getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (power != null && !power.isInteractive) {
            hideView()
            return
        }

        val root = try {
            service.rootInActiveWindow
        } catch (e: Exception) {
            Log.w(TAG, "Could not read rootInActiveWindow", e)
            null
        }
        val activePackage = root?.packageName?.toString()
        if (activePackage == null || activePackage !in enabled) {
            hideView()
            return
        }
        val rule = TabCovers.ruleFor(activePackage)
        if (rule == null) {
            hideView()
            return
        }

        val windows = snapshotWindows()
        // Bail out before walking the node tree when the keyboard is up.
        if (TabCovers.hasVisibleIme(windows)) {
            hideView()
            return
        }

        val screenBounds = currentScreenBounds()
        if (screenBounds.isEmpty) {
            hideView()
            return
        }

        val appWindowBounds = windows
            .filter { it.kind == TabCovers.WindowKind.APPLICATION && it.packageName == activePackage }
            .let { list -> list.firstOrNull { it.focused || it.active } ?: list.maxByOrNull { it.layer } }
            ?.bounds
            ?.takeIf { !it.isEmpty }
            ?: screenBounds

        val nodes = collectCandidateNodes(root, activePackage, rule, appWindowBounds, screenBounds)
        val isNightMode = (service.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        val darkSurfaceActive = if (isNightMode) false else isDarkSurfaceVisible(root, activePackage, rule)

        val decision = TabCovers.decide(
            TabCovers.ScreenState(
                consentAllowed = true,
                screenInteractive = true,
                activePackage = activePackage,
                enabledPackages = enabled,
                screenBounds = screenBounds,
                windows = windows,
                nodes = nodes,
                isNightMode = isNightMode,
                darkSurfaceActive = darkSurfaceActive
            )
        )

        when (decision) {
            is TabCovers.CoverDecision.Hide -> hideView()
            is TabCovers.CoverDecision.Show -> showOrUpdateView(decision)
        }
    }

    // ---- Accessibility tree reading (read-only, bounded) -------------------

    private fun snapshotWindows(): List<TabCovers.WindowSnapshot> {
        val rawWindows = try {
            service.windows
        } catch (e: Exception) {
            Log.w(TAG, "Could not read windows", e)
            return emptyList()
        } ?: return emptyList()

        val rect = Rect()
        val out = ArrayList<TabCovers.WindowSnapshot>(rawWindows.size)
        for (win in rawWindows) {
            try {
                win.getBoundsInScreen(rect)
                val kind = when (win.type) {
                    AccessibilityWindowInfo.TYPE_APPLICATION -> TabCovers.WindowKind.APPLICATION
                    AccessibilityWindowInfo.TYPE_INPUT_METHOD -> TabCovers.WindowKind.INPUT_METHOD
                    AccessibilityWindowInfo.TYPE_SYSTEM -> TabCovers.WindowKind.SYSTEM
                    AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY -> TabCovers.WindowKind.ACCESSIBILITY_OVERLAY
                    else -> TabCovers.WindowKind.OTHER
                }
                val pkg = if (kind == TabCovers.WindowKind.APPLICATION) {
                    try { win.root?.packageName?.toString() } catch (_: Exception) { null }
                } else {
                    null
                }
                val pip = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    win.isInPictureInPictureMode
                } else {
                    false
                }
                out.add(
                    TabCovers.WindowSnapshot(
                        kind = kind,
                        packageName = pkg,
                        layer = win.layer,
                        bounds = TabCovers.ScreenRect(rect.left, rect.top, rect.right, rect.bottom),
                        focused = win.isFocused,
                        active = win.isActive,
                        inPictureInPicture = pip
                    )
                )
            } catch (_: Exception) {
                // Skip stale window entries safely.
            }
        }
        return out
    }

    private fun collectCandidateNodes(
        root: AccessibilityNodeInfo,
        packageName: String,
        rule: TabCovers.TabRule,
        appWindowBounds: TabCovers.ScreenRect,
        screenBounds: TabCovers.ScreenRect
    ): List<TabCovers.NodeSnapshot> {
        // Fast path: query the tab view IDs and bottom-bar container IDs via
        // the platform's indexed finder before doing a wider walk.
        val fast = ArrayList<TabCovers.NodeSnapshot>(24)
        for (id in rule.tabViewIds) {
            val matches = safeFindById(root, "$packageName:id/$id")
            for (node in matches) {
                snapshotNode(node, packageName, inBottomBar = true, tabContainerBounds = null)?.let {
                    fast.add(it)
                }
            }
        }
        for (barId in rule.barContainerIds) {
            val bars = safeFindById(root, "$packageName:id/$barId")
            for (bar in bars) {
                if (!safeVisible(bar)) continue
                walkSubtree(
                    start = bar,
                    packageName = packageName,
                    rule = rule,
                    startInBottomBar = true,
                    appWindowBounds = appWindowBounds,
                    screenBounds = screenBounds,
                    maxNodes = TabCovers.MAX_BAR_NODES,
                    maxDepth = TabCovers.MAX_BAR_DEPTH,
                    out = fast
                )
            }
        }
        if (TabCovers.findTabBounds(rule, fast, appWindowBounds, screenBounds) != null) {
            return fast
        }

        // Fallback: bounded BFS over the active window in case an app update
        // renamed the bottom-bar container ID.
        val fallback = ArrayList<TabCovers.NodeSnapshot>(32)
        walkSubtree(
            start = root,
            packageName = packageName,
            rule = rule,
            startInBottomBar = false,
            appWindowBounds = appWindowBounds,
            screenBounds = screenBounds,
            maxNodes = TabCovers.MAX_NODES,
            maxDepth = TabCovers.MAX_DEPTH,
            out = fallback
        )
        return fallback
    }

    private data class WalkItem(
        val node: AccessibilityNodeInfo,
        val depth: Int,
        val inBottomBar: Boolean,
        val tabContainerBounds: TabCovers.ScreenRect?
    )

    private fun walkSubtree(
        start: AccessibilityNodeInfo,
        packageName: String,
        rule: TabCovers.TabRule,
        startInBottomBar: Boolean,
        appWindowBounds: TabCovers.ScreenRect,
        screenBounds: TabCovers.ScreenRect,
        maxNodes: Int,
        maxDepth: Int,
        out: MutableList<TabCovers.NodeSnapshot>
    ) {
        val queue = ArrayDeque<WalkItem>()
        queue.addLast(WalkItem(start, 0, startInBottomBar, null))
        var obtained = 1

        while (queue.isNotEmpty()) {
            val item = queue.removeFirst()
            val node = item.node
            val bareId = try {
                TabCovers.bareViewId(node.viewIdResourceName, packageName)
            } catch (_: Exception) {
                null
            }
            val inBar = item.inBottomBar || (bareId != null && bareId in rule.barContainerIds)
            val snap = snapshotNode(node, packageName, inBar, item.tabContainerBounds, bareId)

            val nextContainer = if (item.tabContainerBounds != null) {
                item.tabContainerBounds
            } else if (snap != null && snap.visibleToUser && snap.clickable &&
                TabCovers.isValidTabBounds(snap.bounds, appWindowBounds, screenBounds)
            ) {
                snap.bounds
            } else {
                null
            }

            if (snap != null && snap.visibleToUser &&
                (snap.viewId != null || !snap.contentDescription.isNullOrEmpty() || !snap.text.isNullOrEmpty())
            ) {
                out.add(snap)
            }

            if (item.depth >= maxDepth) continue
            val childCount = try { node.childCount } catch (_: Exception) { 0 }
            for (i in 0 until childCount) {
                if (obtained >= maxNodes) break
                val child = try { node.getChild(i) } catch (_: Exception) { null } ?: continue
                obtained++
                queue.addLast(WalkItem(child, item.depth + 1, inBar, nextContainer))
            }
        }
    }

    private fun snapshotNode(
        node: AccessibilityNodeInfo,
        packageName: String,
        inBottomBar: Boolean,
        tabContainerBounds: TabCovers.ScreenRect?,
        precomputedBareId: String? = null
    ): TabCovers.NodeSnapshot? = try {
        val r = Rect()
        node.getBoundsInScreen(r)
        TabCovers.NodeSnapshot(
            viewId = precomputedBareId ?: TabCovers.bareViewId(node.viewIdResourceName, packageName),
            contentDescription = node.contentDescription?.toString(),
            text = node.text?.toString(),
            bounds = TabCovers.ScreenRect(r.left, r.top, r.right, r.bottom),
            visibleToUser = node.isVisibleToUser,
            clickable = node.isClickable,
            inBottomBar = inBottomBar,
            tabContainerBounds = tabContainerBounds
        )
    } catch (_: Exception) {
        null
    }

    private fun isDarkSurfaceVisible(
        root: AccessibilityNodeInfo,
        packageName: String,
        rule: TabCovers.TabRule
    ): Boolean {
        for (id in rule.darkSurfaceIds) {
            val matches = safeFindById(root, "$packageName:id/$id")
            if (matches.any { safeVisible(it) }) return true
        }
        return false
    }

    private fun safeFindById(root: AccessibilityNodeInfo, fullId: String): List<AccessibilityNodeInfo> =
        try {
            root.findAccessibilityNodeInfosByViewId(fullId) ?: emptyList()
        } catch (_: Exception) {
            emptyList()
        }

    private fun safeVisible(node: AccessibilityNodeInfo): Boolean =
        try { node.isVisibleToUser } catch (_: Exception) { false }

    private fun currentScreenBounds(): TabCovers.ScreenRect {
        val wm = windowManager ?: return TabCovers.ScreenRect(0, 0, 0, 0)
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val b = wm.maximumWindowMetrics.bounds
                TabCovers.ScreenRect(b.left, b.top, b.right, b.bottom)
            } else {
                val dm = DisplayMetrics()
                @Suppress("DEPRECATION")
                wm.defaultDisplay.getRealMetrics(dm)
                TabCovers.ScreenRect(0, 0, dm.widthPixels, dm.heightPixels)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Could not read display bounds", e)
            val dm = service.resources.displayMetrics
            TabCovers.ScreenRect(0, 0, dm.widthPixels, dm.heightPixels)
        }
    }

    // ---- WindowManager TYPE_ACCESSIBILITY_OVERLAY --------------------------

    private fun showOrUpdateView(decision: TabCovers.CoverDecision.Show) {
        val wm = windowManager ?: return
        val existing = overlayView
        if (existing != null) {
            if (shownColor != decision.color) {
                existing.setBackgroundColor(decision.color)
                shownColor = decision.color
            }
            if (shownBounds != decision.bounds) {
                try {
                    wm.updateViewLayout(existing, buildLayoutParams(decision.bounds))
                    shownBounds = decision.bounds
                } catch (e: Exception) {
                    Log.w(TAG, "Could not update tab cover layout; removing", e)
                    hideView()
                    return
                }
            }
            shownPackage = decision.packageName
            return
        }

        val view = View(service).apply {
            setBackgroundColor(decision.color)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            isFocusable = false
            isClickable = true
            setOnTouchListener { _, _ -> true }
        }
        try {
            wm.addView(view, buildLayoutParams(decision.bounds))
            overlayView = view
            shownPackage = decision.packageName
            shownBounds = decision.bounds
            shownColor = decision.color
        } catch (e: Exception) {
            Log.w(TAG, "Could not add tab cover overlay", e)
            overlayView = null
            shownPackage = null
            shownBounds = null
            shownColor = null
        }
    }

    private fun hideView() {
        val view = overlayView ?: run {
            shownPackage = null
            shownBounds = null
            shownColor = null
            return
        }
        try {
            windowManager?.removeView(view)
        } catch (e: Exception) {
            Log.w(TAG, "Tab cover overlay was already detached", e)
        }
        overlayView = null
        shownPackage = null
        shownBounds = null
        shownColor = null
    }

    private fun buildLayoutParams(bounds: TabCovers.ScreenRect): WindowManager.LayoutParams {
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        return WindowManager.LayoutParams(
            bounds.width,
            bounds.height,
            bounds.left,
            bounds.top,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            flags,
            PixelFormat.OPAQUE
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                layoutInDisplayCutoutMode =
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                    } else {
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                    }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                fitInsetsTypes = 0
            }
        }
    }

    // ---- Scheduling & preference listeners ---------------------------------

    private fun scheduleSettleChecks() {
        cancelSettleChecks()
        for (delayMs in SETTLE_DELAYS_MS) {
            val r = Runnable { evaluateNow() }
            settleRunnables.add(r)
            handler.postDelayed(r, delayMs)
        }
    }

    private fun cancelSettleChecks() {
        for (r in settleRunnables) handler.removeCallbacks(r)
        settleRunnables.clear()
    }

    private fun cancelTrailing() {
        handler.removeCallbacks(trailingEval)
        trailingScheduled = false
    }

    private fun cancelScheduled() {
        cancelTrailing()
        cancelSettleChecks()
    }

    private fun registerPrefListeners() {
        if (listenersRegistered) return
        try {
            service.applicationContext
                .getSharedPreferences(SharedState.PREFS, Context.MODE_PRIVATE)
                .registerOnSharedPreferenceChangeListener(sharedPrefsListener)
            service.applicationContext
                .getSharedPreferences(CONSENT_PREFS, Context.MODE_PRIVATE)
                .registerOnSharedPreferenceChangeListener(consentPrefsListener)
            listenersRegistered = true
        } catch (e: Exception) {
            Log.w(TAG, "Could not register preference listeners for tab covers", e)
        }
    }

    private fun unregisterPrefListeners() {
        if (!listenersRegistered) return
        try {
            service.applicationContext
                .getSharedPreferences(SharedState.PREFS, Context.MODE_PRIVATE)
                .unregisterOnSharedPreferenceChangeListener(sharedPrefsListener)
            service.applicationContext
                .getSharedPreferences(CONSENT_PREFS, Context.MODE_PRIVATE)
                .unregisterOnSharedPreferenceChangeListener(consentPrefsListener)
        } catch (e: Exception) {
            Log.w(TAG, "Could not unregister preference listeners for tab covers", e)
        }
        listenersRegistered = false
    }

    private fun onMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else handler.post(block)
    }
}
