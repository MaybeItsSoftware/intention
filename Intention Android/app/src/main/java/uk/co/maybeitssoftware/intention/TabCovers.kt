package uk.co.maybeitssoftware.intention

import android.content.Context
import org.json.JSONObject

/**
 * Pure, deterministic rules for covering the Shorts / Reels bottom-bar tab
 * buttons in YouTube and Instagram on Android.
 *
 * Play's AccessibilityService policy requires deterministic, rule-based
 * matching compiled into the APK (the same boundary as AppParts.kt). Nothing
 * here reads user messages, nothing leaves the device, and nothing ever drives
 * an action in another app.
 *
 * Everything in this file is pure Kotlin (no framework geometry/window calls)
 * so every matching, obstruction, colour, and show/remove case is unit-tested
 * on the JVM.
 */
object TabCovers {

    const val YOUTUBE_PACKAGE = "com.google.android.youtube"
    const val INSTAGRAM_PACKAGE = "com.instagram.android"

    // Bounds of the fallback tree walk when neither a direct tab view ID nor a
    // bottom-bar container ID matched. Same conservative budget as AppParts.kt.
    const val MAX_NODES = 400
    const val MAX_DEPTH = 14
    const val MAX_BAR_NODES = 80
    const val MAX_BAR_DEPTH = 8

    // Bottom-bar tab geometry guards relative to the app window.
    const val MIN_TAB_PX = 24
    const val MAX_TAB_WIDTH_RATIO = 0.45
    const val MAX_TAB_HEIGHT_RATIO = 0.22
    const val MIN_TAB_TOP_RATIO = 0.65
    const val MIN_TAB_BOTTOM_RATIO = 0.78

    // Light and dark bottom-bar colours for each app (opaque ARGB).
    const val COLOR_WHITE = 0xFFFFFFFF.toInt()
    const val COLOR_YOUTUBE_DARK = 0xFF0F0F0F.toInt()
    const val COLOR_INSTAGRAM_DARK = 0xFF000000.toInt()

    data class ScreenRect(val left: Int, val top: Int, val right: Int, val bottom: Int) {
        val width: Int get() = right - left
        val height: Int get() = bottom - top
        val isEmpty: Boolean get() = width <= 0 || height <= 0
        val area: Long get() = if (isEmpty) 0L else width.toLong() * height.toLong()
        val centerY: Int get() = top + height / 2

        fun intersects(other: ScreenRect): Boolean =
            !isEmpty && !other.isEmpty &&
                left < other.right && other.left < right &&
                top < other.bottom && other.top < bottom

        fun clipTo(container: ScreenRect): ScreenRect = ScreenRect(
            left = maxOf(left, container.left),
            top = maxOf(top, container.top),
            right = minOf(right, container.right),
            bottom = minOf(bottom, container.bottom)
        )
    }

    enum class WindowKind {
        APPLICATION,
        INPUT_METHOD,
        SYSTEM,
        ACCESSIBILITY_OVERLAY,
        OTHER
    }

    data class WindowSnapshot(
        val kind: WindowKind,
        val packageName: String?,
        val layer: Int,
        val bounds: ScreenRect,
        val focused: Boolean = false,
        val active: Boolean = false,
        val inPictureInPicture: Boolean = false
    )

    data class NodeSnapshot(
        val viewId: String?,
        val contentDescription: String?,
        val text: String?,
        val bounds: ScreenRect,
        val visibleToUser: Boolean,
        val clickable: Boolean,
        val inBottomBar: Boolean = false,
        // Enclosing clickable tab button bounds when this node is a child
        // label or icon inside a tab button.
        val tabContainerBounds: ScreenRect? = null
    )

    data class TabRule(
        val packageName: String,
        val barContainerIds: List<String>,
        val tabViewIds: List<String>,
        val strictDescriptions: List<Regex>,
        val barDescriptions: List<Regex>,
        val labelTexts: List<Regex>,
        val darkSurfaceIds: List<String>,
        val lightBarColor: Int,
        val darkBarColor: Int
    )

    data class ScreenState(
        val consentAllowed: Boolean,
        val screenInteractive: Boolean,
        val activePackage: String?,
        val enabledPackages: Set<String>,
        val screenBounds: ScreenRect,
        val windows: List<WindowSnapshot>,
        val nodes: List<NodeSnapshot>,
        val isNightMode: Boolean,
        val darkSurfaceActive: Boolean = false
    )

    sealed class CoverDecision {
        object Hide : CoverDecision()
        data class Show(
            val packageName: String,
            val bounds: ScreenRect,
            val color: Int
        ) : CoverDecision()
    }

    private fun ci(pattern: String) = Regex(pattern, RegexOption.IGNORE_CASE)

    /**
     * Static rule table, keyed by Android package name. Must stay in step with
     * `APP_TAB_COVERS` in `shared/rules.js`.
     *
     * Note on Instagram naming: `clips_tab` is Reels (`reel_*` is Stories).
     * Note on YouTube naming: `reel_recycler` / `reel_player_page_container`
     * are Shorts.
     */
    val RULES: Map<String, TabRule> = mapOf(
        YOUTUBE_PACKAGE to TabRule(
            packageName = YOUTUBE_PACKAGE,
            barContainerIds = listOf("pivot_bar", "bottom_bar_container"),
            tabViewIds = listOf("pivot_bar_shorts_tab"),
            strictDescriptions = listOf(
                ci("^shorts$"),
                ci("^shorts,\\s.*"),
                ci("^shorts\\s+tab$")
            ),
            barDescriptions = listOf(
                ci("^shorts$"),
                ci("^shorts[,\\s·•\\-].*")
            ),
            labelTexts = listOf(ci("^shorts$")),
            darkSurfaceIds = listOf(
                "reel_recycler",
                "reel_player_page_container",
                "reel_watch_fragment_root"
            ),
            lightBarColor = COLOR_WHITE,
            darkBarColor = COLOR_YOUTUBE_DARK
        ),
        INSTAGRAM_PACKAGE to TabRule(
            packageName = INSTAGRAM_PACKAGE,
            barContainerIds = listOf("tab_bar"),
            tabViewIds = listOf("clips_tab"),
            strictDescriptions = listOf(
                ci("^reels?$"),
                ci("^reels?,\\s.*"),
                ci("^reels?\\s+tab$")
            ),
            barDescriptions = listOf(
                ci("^reels?$"),
                ci("^reels?[,\\s·•\\-].*")
            ),
            labelTexts = listOf(ci("^reels?$")),
            darkSurfaceIds = listOf(
                "clips_viewer_view_pager",
                "clips_viewer_media_container",
                "clips_video_container",
                "reel_viewer_root"
            ),
            lightBarColor = COLOR_WHITE,
            darkBarColor = COLOR_INSTAGRAM_DARK
        )
    )

    fun ruleFor(packageName: String?): TabRule? = packageName?.let { RULES[it] }

    /**
     * Packages whose tab cover is currently enabled. Applies regardless of
     * active passes or blocking hours: only checks that the app is in
     * `blockedApps` and has `hideTab == true` in `appLimits`.
     */
    fun enabledPackages(context: Context): Set<String> =
        enabledPackages(SharedState.blockedApps(context), SharedState.appLimits(context))

    fun enabledPackages(blockedApps: Set<String>, appLimits: JSONObject): Set<String> {
        if (blockedApps.isEmpty()) return emptySet()
        val out = HashSet<String>(RULES.size)
        for (pkg in RULES.keys) {
            if (pkg !in blockedApps) continue
            val entry = appLimits.optJSONObject(pkg) ?: continue
            if (entry.optBoolean("hideTab", false)) out.add(pkg)
        }
        return out
    }

    /**
     * Decides whether a tab cover should be shown, where, and in what colour,
     * or whether any existing cover must be removed.
     *
     * Always fails safe to [CoverDecision.Hide]: a stray cover over another
     * app, the keyboard, a fullscreen video, or a system sheet is the worst
     * failure mode.
     */
    fun decide(state: ScreenState): CoverDecision {
        if (!state.consentAllowed) return CoverDecision.Hide
        if (!state.screenInteractive) return CoverDecision.Hide
        val pkg = state.activePackage ?: return CoverDecision.Hide
        if (pkg !in state.enabledPackages) return CoverDecision.Hide
        val rule = RULES[pkg] ?: return CoverDecision.Hide
        if (state.screenBounds.isEmpty) return CoverDecision.Hide

        // Any visible input method (soft keyboard) hides the cover immediately.
        if (hasVisibleIme(state.windows)) return CoverDecision.Hide

        val appWindow = resolveAppWindow(state.windows, pkg)
        if (state.windows.isNotEmpty()) {
            if (appWindow == null || appWindow.inPictureInPicture) return CoverDecision.Hide
            // Another application window holding focus means the target app is
            // not the foreground target (e.g. a dialog, share sheet, or our own
            // coaching screen).
            if (state.windows.any {
                    it.kind == WindowKind.APPLICATION &&
                        it.packageName != pkg &&
                        !it.inPictureInPicture &&
                        it.focused
                }
            ) {
                return CoverDecision.Hide
            }
        }

        val appWindowBounds = appWindow?.bounds?.takeIf { !it.isEmpty } ?: state.screenBounds
        val tabBounds = findTabBounds(rule, state.nodes, appWindowBounds, state.screenBounds)
            ?: return CoverDecision.Hide

        if (isObstructed(state.windows, pkg, appWindow, tabBounds)) return CoverDecision.Hide

        val color = if (state.isNightMode || state.darkSurfaceActive) {
            rule.darkBarColor
        } else {
            rule.lightBarColor
        }
        return CoverDecision.Show(pkg, tabBounds, color)
    }

    fun hasVisibleIme(windows: List<WindowSnapshot>): Boolean =
        windows.any { it.kind == WindowKind.INPUT_METHOD && !it.bounds.isEmpty }

    private fun resolveAppWindow(windows: List<WindowSnapshot>, pkg: String): WindowSnapshot? {
        val matching = windows.filter { it.kind == WindowKind.APPLICATION && it.packageName == pkg }
        if (matching.isEmpty()) return null
        return matching.firstOrNull { it.focused || it.active }
            ?: matching.maxByOrNull { it.layer }
    }

    private fun isObstructed(
        windows: List<WindowSnapshot>,
        pkg: String,
        appWindow: WindowSnapshot?,
        tabBounds: ScreenRect
    ): Boolean {
        if (windows.isEmpty()) return false
        val appLayer = appWindow?.layer ?: 0
        val tabCenterY = tabBounds.centerY
        for (win in windows) {
            if (win.bounds.isEmpty) continue
            when (win.kind) {
                WindowKind.ACCESSIBILITY_OVERLAY -> continue
                WindowKind.INPUT_METHOD -> return true
                WindowKind.APPLICATION -> {
                    if (win.packageName != pkg && !win.inPictureInPicture &&
                        win.layer > appLayer && win.bounds.intersects(tabBounds)
                    ) {
                        return true
                    }
                }
                WindowKind.SYSTEM -> {
                    // Status bar sits above the tab and never intersects it.
                    // A gesture-navigation pill at the very bottom edge may
                    // graze the bottom few pixels of an edge-to-edge tab bar
                    // without covering its vertical centre; a notification
                    // shade, recents, power menu, or system dialog covers the
                    // centre of the tab and hides the cover immediately.
                    if (win.bounds.intersects(tabBounds) &&
                        tabCenterY >= win.bounds.top && tabCenterY < win.bounds.bottom
                    ) {
                        return true
                    }
                }
                WindowKind.OTHER -> {
                    if (win.layer > appLayer && win.bounds.intersects(tabBounds)) return true
                }
            }
        }
        return false
    }

    /**
     * Picks the best visible, on-screen bottom-bar tab button bounds matching
     * [rule], or null when the tab is absent or not in a valid bottom-bar slot.
     */
    fun findTabBounds(
        rule: TabRule,
        nodes: List<NodeSnapshot>,
        appWindowBounds: ScreenRect,
        screenBounds: ScreenRect
    ): ScreenRect? {
        if (appWindowBounds.isEmpty || screenBounds.isEmpty) return null
        val clipContainer = appWindowBounds.clipTo(screenBounds)
        if (clipContainer.isEmpty) return null

        var bestTier = Int.MAX_VALUE
        var bestArea = -1L
        var bestBounds: ScreenRect? = null

        for (node in nodes) {
            if (!node.visibleToUser) continue
            val match = matchNode(rule, node) ?: continue
            val (tier, rawBounds) = match
            if (!isValidTabBounds(rawBounds, appWindowBounds, screenBounds)) continue
            val clipped = rawBounds.clipTo(clipContainer)
            if (clipped.isEmpty) continue

            if (tier < bestTier || (tier == bestTier && clipped.area > bestArea)) {
                bestTier = tier
                bestArea = clipped.area
                bestBounds = clipped
            }
        }
        return bestBounds
    }

    private fun matchNode(rule: TabRule, node: NodeSnapshot): Pair<Int, ScreenRect>? {
        val id = node.viewId
        if (id != null && id in rule.tabViewIds) {
            return 0 to node.bounds
        }

        val desc = node.contentDescription?.trim()
        val text = node.text?.trim()
        val resolvedBounds = if (node.clickable) node.bounds else (node.tabContainerBounds ?: node.bounds)

        if (node.inBottomBar) {
            if (!desc.isNullOrEmpty() && rule.barDescriptions.any { it.matches(desc) }) {
                return 1 to resolvedBounds
            }
            if (!text.isNullOrEmpty() && rule.labelTexts.any { it.matches(text) }) {
                return 2 to (node.tabContainerBounds ?: node.bounds)
            }
            return null
        }

        // Fallback when the bottom-bar container ID was not found (e.g. an app
        // update renamed pivot_bar or tab_bar): require a clickable tab button
        // (or a label inside one) plus strict tab wording so feed items and
        // shelf headers never match.
        if (!node.clickable && node.tabContainerBounds == null) return null

        if (!desc.isNullOrEmpty() && rule.strictDescriptions.any { it.matches(desc) }) {
            return 3 to resolvedBounds
        }
        if (!text.isNullOrEmpty() && rule.labelTexts.any { it.matches(text) }) {
            return 4 to resolvedBounds
        }
        return null
    }

    /**
     * Checks that [bounds] are on-screen, tab-sized, and positioned inside the
     * bottom navigation bar strip of [appWindowBounds]. Rejects offscreen
     * lingering tabs, top filter chips, mid-feed Shorts shelves, tall video
     * cards, and bars pushed up by a soft keyboard.
     */
    fun isValidTabBounds(
        bounds: ScreenRect,
        appWindowBounds: ScreenRect,
        screenBounds: ScreenRect
    ): Boolean {
        if (bounds.isEmpty || appWindowBounds.isEmpty || screenBounds.isEmpty) return false
        val clipContainer = appWindowBounds.clipTo(screenBounds)
        val visible = bounds.clipTo(clipContainer)
        if (visible.isEmpty) return false

        // At least half the tab must be visible inside the app window & screen.
        if (visible.width * 2 < bounds.width || visible.height * 2 < bounds.height) return false

        // Tab size sanity checks.
        if (bounds.width < MIN_TAB_PX || bounds.height < MIN_TAB_PX) return false
        if (bounds.width > (appWindowBounds.width * MAX_TAB_WIDTH_RATIO).toInt()) return false
        if (bounds.height > (appWindowBounds.height * MAX_TAB_HEIGHT_RATIO).toInt()) return false
        if (bounds.height > bounds.width * 2) return false

        // Bottom-bar placement within the app window.
        val minTop = appWindowBounds.top + (appWindowBounds.height * MIN_TAB_TOP_RATIO).toInt()
        val minBottom = appWindowBounds.top + (appWindowBounds.height * MIN_TAB_BOTTOM_RATIO).toInt()
        if (bounds.top < minTop) return false
        if (bounds.bottom < minBottom) return false

        return true
    }

    fun bareViewId(rawId: String?, packageName: String): String? {
        if (rawId == null) return null
        val prefix = "$packageName:id/"
        return if (rawId.startsWith(prefix)) rawId.substring(prefix.length) else null
    }
}
