package uk.co.maybeitssoftware.intention

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for [TabCovers]: static rule matching, bottom-bar geometry,
 * light/dark bar colours, consent gating, and every show/remove trigger.
 */
class TabCoversTest {

    // Note10+ portrait geometry: 1080 x 2280, 56dp bottom bar above 48dp nav bar.
    private val PORTRAIT = TabCovers.ScreenRect(0, 0, 1080, 2280)
    private val LANDSCAPE = TabCovers.ScreenRect(0, 0, 2280, 1080)

    private val YT_SHORTS_TAB = TabCovers.ScreenRect(216, 2007, 432, 2154)
    private val IG_REELS_TAB = TabCovers.ScreenRect(648, 2007, 864, 2154)
    private val YT_SHORTS_LANDSCAPE = TabCovers.ScreenRect(456, 807, 912, 954)

    private fun appWindow(
        pkg: String,
        bounds: TabCovers.ScreenRect = PORTRAIT,
        layer: Int = 10,
        focused: Boolean = true,
        pip: Boolean = false
    ) = TabCovers.WindowSnapshot(
        kind = TabCovers.WindowKind.APPLICATION,
        packageName = pkg,
        layer = layer,
        bounds = bounds,
        focused = focused,
        active = focused,
        inPictureInPicture = pip
    )

    private fun systemWindow(bounds: TabCovers.ScreenRect, layer: Int = 50) =
        TabCovers.WindowSnapshot(
            kind = TabCovers.WindowKind.SYSTEM,
            packageName = null,
            layer = layer,
            bounds = bounds
        )

    private fun imeWindow(bounds: TabCovers.ScreenRect = TabCovers.ScreenRect(0, 1380, 1080, 2280)) =
        TabCovers.WindowSnapshot(
            kind = TabCovers.WindowKind.INPUT_METHOD,
            packageName = null,
            layer = 40,
            bounds = bounds
        )

    private fun youtubeShortsNode(
        bounds: TabCovers.ScreenRect = YT_SHORTS_TAB,
        desc: String? = "Shorts",
        text: String? = null,
        viewId: String? = null,
        visible: Boolean = true,
        clickable: Boolean = true,
        inBottomBar: Boolean = true,
        tabContainerBounds: TabCovers.ScreenRect? = null
    ) = TabCovers.NodeSnapshot(
        viewId = viewId,
        contentDescription = desc,
        text = text,
        bounds = bounds,
        visibleToUser = visible,
        clickable = clickable,
        inBottomBar = inBottomBar,
        tabContainerBounds = tabContainerBounds
    )

    private fun instagramReelsNode(
        bounds: TabCovers.ScreenRect = IG_REELS_TAB,
        viewId: String? = "clips_tab",
        desc: String? = "Reels",
        text: String? = null,
        visible: Boolean = true,
        clickable: Boolean = true,
        inBottomBar: Boolean = true,
        tabContainerBounds: TabCovers.ScreenRect? = null
    ) = TabCovers.NodeSnapshot(
        viewId = viewId,
        contentDescription = desc,
        text = text,
        bounds = bounds,
        visibleToUser = visible,
        clickable = clickable,
        inBottomBar = inBottomBar,
        tabContainerBounds = tabContainerBounds
    )

    private fun state(
        consentAllowed: Boolean = true,
        screenInteractive: Boolean = true,
        activePackage: String? = TabCovers.YOUTUBE_PACKAGE,
        enabledPackages: Set<String> = setOf(TabCovers.YOUTUBE_PACKAGE),
        screenBounds: TabCovers.ScreenRect = PORTRAIT,
        windows: List<TabCovers.WindowSnapshot> = listOf(
            systemWindow(TabCovers.ScreenRect(0, 0, 1080, 84)),
            appWindow(activePackage ?: TabCovers.YOUTUBE_PACKAGE, bounds = screenBounds),
            systemWindow(TabCovers.ScreenRect(0, 2154, 1080, 2280))
        ),
        nodes: List<TabCovers.NodeSnapshot> = listOf(youtubeShortsNode()),
        isNightMode: Boolean = false,
        darkSurfaceActive: Boolean = false
    ) = TabCovers.ScreenState(
        consentAllowed = consentAllowed,
        screenInteractive = screenInteractive,
        activePackage = activePackage,
        enabledPackages = enabledPackages,
        screenBounds = screenBounds,
        windows = windows,
        nodes = nodes,
        isNightMode = isNightMode,
        darkSurfaceActive = darkSurfaceActive
    )

    // ---- Opt-in setting (off by default) ----------------------------------

    @Test
    fun enabledPackagesIsOffByDefaultAndIgnoresUnsupportedOrUnblockedApps() {
        val blocked = setOf(TabCovers.YOUTUBE_PACKAGE, TabCovers.INSTAGRAM_PACKAGE, "com.reddit.frontpage")
        assertTrue(TabCovers.enabledPackages(blocked, JSONObject()).isEmpty())

        val limits = JSONObject()
            .put(TabCovers.YOUTUBE_PACKAGE, JSONObject().put("hideTab", true))
            .put(TabCovers.INSTAGRAM_PACKAGE, JSONObject().put("hideTab", false))
            .put("com.reddit.frontpage", JSONObject().put("hideTab", true))
        assertEquals(setOf(TabCovers.YOUTUBE_PACKAGE), TabCovers.enabledPackages(blocked, limits))

        // Removing the app from blockedApps turns the cover off even if limits had a stale entry.
        assertTrue(TabCovers.enabledPackages(setOf(TabCovers.INSTAGRAM_PACKAGE), limits).isEmpty())
    }

    // ---- Rule matching & geometry -----------------------------------------

    @Test
    fun matchesYouTubeShortsTabByDescriptionAndBadgeSuffixInPivotBar() {
        val rule = TabCovers.ruleFor(TabCovers.YOUTUBE_PACKAGE)!!
        assertEquals(
            YT_SHORTS_TAB,
            TabCovers.findTabBounds(rule, listOf(youtubeShortsNode(desc = "Shorts")), PORTRAIT, PORTRAIT)
        )
        assertEquals(
            YT_SHORTS_TAB,
            TabCovers.findTabBounds(rule, listOf(youtubeShortsNode(desc = "Shorts, new content")), PORTRAIT, PORTRAIT)
        )
        assertEquals(
            YT_SHORTS_TAB,
            TabCovers.findTabBounds(rule, listOf(youtubeShortsNode(desc = "Shorts tab")), PORTRAIT, PORTRAIT)
        )
    }

    @Test
    fun matchesYouTubeShortsChildTextAndUsesEnclosingTabContainerBounds() {
        val rule = TabCovers.ruleFor(TabCovers.YOUTUBE_PACKAGE)!!
        val labelOnlyBounds = TabCovers.ScreenRect(260, 2100, 388, 2144)
        val childLabel = youtubeShortsNode(
            bounds = labelOnlyBounds,
            desc = null,
            text = "Shorts",
            viewId = "text",
            clickable = false,
            inBottomBar = true,
            tabContainerBounds = YT_SHORTS_TAB
        )
        assertEquals(
            YT_SHORTS_TAB,
            TabCovers.findTabBounds(rule, listOf(childLabel), PORTRAIT, PORTRAIT)
        )
    }

    @Test
    fun matchesYouTubeShortsFallbackOutsidePivotBarOnlyWhenClickableInBottomStrip() {
        val rule = TabCovers.ruleFor(TabCovers.YOUTUBE_PACKAGE)!!
        val fallbackTab = youtubeShortsNode(inBottomBar = false, clickable = true, desc = "Shorts")
        assertEquals(YT_SHORTS_TAB, TabCovers.findTabBounds(rule, listOf(fallbackTab), PORTRAIT, PORTRAIT))

        // Non-clickable text outside pivot_bar with no tab container is rejected.
        val nonClickable = youtubeShortsNode(
            inBottomBar = false,
            clickable = false,
            desc = null,
            text = "Shorts",
            tabContainerBounds = null
        )
        assertNull(TabCovers.findTabBounds(rule, listOf(nonClickable), PORTRAIT, PORTRAIT))

        // Feed title starting with "Shorts" outside pivot_bar is rejected.
        val feedTitle = youtubeShortsNode(
            inBottomBar = false,
            clickable = true,
            desc = "Shorts compilation 2026"
        )
        assertNull(TabCovers.findTabBounds(rule, listOf(feedTitle), PORTRAIT, PORTRAIT))
    }

    @Test
    fun rejectsTopFilterChipMidFeedHeaderAndTallShortsCard() {
        val rule = TabCovers.ruleFor(TabCovers.YOUTUBE_PACKAGE)!!
        val topChip = youtubeShortsNode(
            bounds = TabCovers.ScreenRect(180, 240, 340, 320),
            inBottomBar = false
        )
        val midShelfHeader = youtubeShortsNode(
            bounds = TabCovers.ScreenRect(32, 1100, 260, 1180),
            inBottomBar = false
        )
        val tallCard = youtubeShortsNode(
            bounds = TabCovers.ScreenRect(16, 1500, 400, 2140),
            inBottomBar = false
        )
        assertNull(TabCovers.findTabBounds(rule, listOf(topChip, midShelfHeader, tallCard), PORTRAIT, PORTRAIT))
    }

    @Test
    fun matchesInstagramReelsTabAndSkipsHiddenOrOffscreenCopies() {
        val rule = TabCovers.ruleFor(TabCovers.INSTAGRAM_PACKAGE)!!
        val offscreenCopy = instagramReelsNode(
            bounds = TabCovers.ScreenRect(-432, 2007, -216, 2154),
            visible = true
        )
        val invisibleCopy = instagramReelsNode(
            bounds = IG_REELS_TAB,
            visible = false
        )
        val liveTab = instagramReelsNode(bounds = IG_REELS_TAB, visible = true)
        assertEquals(
            IG_REELS_TAB,
            TabCovers.findTabBounds(rule, listOf(offscreenCopy, invisibleCopy, liveTab), PORTRAIT, PORTRAIT)
        )
    }

    @Test
    fun instagramStoriesViewIdIsNeverMistakenForReelsTab() {
        val rule = TabCovers.ruleFor(TabCovers.INSTAGRAM_PACKAGE)!!
        val storyNode = instagramReelsNode(
            viewId = "reel_viewer_root",
            desc = null,
            text = null,
            bounds = IG_REELS_TAB
        )
        assertNull(TabCovers.findTabBounds(rule, listOf(storyNode), PORTRAIT, PORTRAIT))
    }

    @Test
    fun clipsPartiallyOffscreenTabAndRejectsMostlyOffscreenTab() {
        val rule = TabCovers.ruleFor(TabCovers.INSTAGRAM_PACKAGE)!!
        // 75% on screen -> kept and clipped to screen edge.
        val mostlyOn = instagramReelsNode(bounds = TabCovers.ScreenRect(920, 2007, 1136, 2154))
        assertEquals(
            TabCovers.ScreenRect(920, 2007, 1080, 2154),
            TabCovers.findTabBounds(rule, listOf(mostlyOn), PORTRAIT, PORTRAIT)
        )
        // Only 20% on screen -> rejected.
        val mostlyOff = instagramReelsNode(bounds = TabCovers.ScreenRect(1036, 2007, 1252, 2154))
        assertNull(TabCovers.findTabBounds(rule, listOf(mostlyOff), PORTRAIT, PORTRAIT))
    }

    // ---- When to show / remove (no stray covers) --------------------------

    @Test
    fun showsCoverWhenConsentedEnabledAndTabVisible() {
        val decision = TabCovers.decide(state())
        assertEquals(
            TabCovers.CoverDecision.Show(TabCovers.YOUTUBE_PACKAGE, YT_SHORTS_TAB, TabCovers.COLOR_WHITE),
            decision
        )
    }

    @Test
    fun hidesWithoutConsent() {
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(state(consentAllowed = false)))
    }

    @Test
    fun hidesWhenScreenTurnsOff() {
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(state(screenInteractive = false)))
    }

    @Test
    fun hidesWhenAppLeavesForeground() {
        val other = state(
            activePackage = "com.android.chrome",
            windows = listOf(appWindow("com.android.chrome"))
        )
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(other))
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(state(activePackage = null)))
    }

    @Test
    fun hidesWhenSettingTurnedOff() {
        assertEquals(
            TabCovers.CoverDecision.Hide,
            TabCovers.decide(state(enabledPackages = emptySet()))
        )
    }

    @Test
    fun hidesWhenTabIsNotFoundSuchAsFullscreenVideo() {
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(state(nodes = emptyList())))
        assertEquals(
            TabCovers.CoverDecision.Hide,
            TabCovers.decide(state(nodes = listOf(youtubeShortsNode(visible = false))))
        )
    }

    @Test
    fun hidesImmediatelyWhenSoftKeyboardIsOpen() {
        val withKeyboard = state(
            windows = listOf(
                appWindow(TabCovers.YOUTUBE_PACKAGE),
                imeWindow()
            )
        )
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(withKeyboard))
    }

    @Test
    fun hidesWhenNotificationShadeOrSystemDialogCoversTab() {
        val shadeDown = state(
            windows = listOf(
                appWindow(TabCovers.YOUTUBE_PACKAGE),
                systemWindow(PORTRAIT, layer = 80)
            )
        )
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(shadeDown))
    }

    @Test
    fun gesturePillGrazingBottomEdgeBelowTabCenterDoesNotFlickerCoverOff() {
        // Tab centerY = 2080; gesture pill covers only 2120..2280 (below centerY).
        val withGestureBar = state(
            windows = listOf(
                systemWindow(TabCovers.ScreenRect(0, 0, 1080, 84)),
                appWindow(TabCovers.YOUTUBE_PACKAGE),
                systemWindow(TabCovers.ScreenRect(0, 2120, 1080, 2280))
            )
        )
        assertTrue(TabCovers.decide(withGestureBar) is TabCovers.CoverDecision.Show)
    }

    @Test
    fun hidesWhenAnotherAppWindowIsFocusedOrOverlapsAbove() {
        val coachOnTop = state(
            windows = listOf(
                appWindow(TabCovers.YOUTUBE_PACKAGE, layer = 10, focused = false),
                appWindow("uk.co.maybeitssoftware.intention", layer = 20, focused = true)
            )
        )
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(coachOnTop))

        val dialogOverTab = state(
            windows = listOf(
                appWindow(TabCovers.YOUTUBE_PACKAGE, layer = 10, focused = true),
                appWindow("com.android.permissioncontroller", bounds = TabCovers.ScreenRect(100, 1800, 980, 2200), layer = 20, focused = false)
            )
        )
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(dialogOverTab))
    }

    @Test
    fun hidesWhenAppIsInPictureInPicture() {
        val pip = state(
            windows = listOf(appWindow(TabCovers.YOUTUBE_PACKAGE, pip = true))
        )
        assertEquals(TabCovers.CoverDecision.Hide, TabCovers.decide(pip))
    }

    @Test
    fun followsRotationAndSplitScreenWindowBounds() {
        val landscapeDecision = TabCovers.decide(
            state(
                screenBounds = LANDSCAPE,
                windows = listOf(appWindow(TabCovers.YOUTUBE_PACKAGE, bounds = LANDSCAPE)),
                nodes = listOf(youtubeShortsNode(bounds = YT_SHORTS_LANDSCAPE))
            )
        )
        assertEquals(
            TabCovers.CoverDecision.Show(TabCovers.YOUTUBE_PACKAGE, YT_SHORTS_LANDSCAPE, TabCovers.COLOR_WHITE),
            landscapeDecision
        )

        val topHalf = TabCovers.ScreenRect(0, 0, 1080, 1140)
        val splitTab = TabCovers.ScreenRect(216, 993, 432, 1140)
        val splitDecision = TabCovers.decide(
            state(
                windows = listOf(
                    appWindow(TabCovers.YOUTUBE_PACKAGE, bounds = topHalf, layer = 10, focused = true),
                    appWindow("com.android.chrome", bounds = TabCovers.ScreenRect(0, 1140, 1080, 2280), layer = 10, focused = false)
                ),
                nodes = listOf(youtubeShortsNode(bounds = splitTab))
            )
        )
        assertEquals(
            TabCovers.CoverDecision.Show(TabCovers.YOUTUBE_PACKAGE, splitTab, TabCovers.COLOR_WHITE),
            splitDecision
        )
    }

    // ---- Cover colour (light / dark + dark player surfaces) ---------------

    @Test
    fun picksAppSpecificLightAndDarkBottomBarColors() {
        // YouTube light vs dark
        assertEquals(
            TabCovers.COLOR_WHITE,
            (TabCovers.decide(state(isNightMode = false)) as TabCovers.CoverDecision.Show).color
        )
        assertEquals(
            TabCovers.COLOR_YOUTUBE_DARK,
            (TabCovers.decide(state(isNightMode = true)) as TabCovers.CoverDecision.Show).color
        )
        // YouTube light mode while Shorts player dark surface is active
        assertEquals(
            TabCovers.COLOR_YOUTUBE_DARK,
            (TabCovers.decide(state(isNightMode = false, darkSurfaceActive = true)) as TabCovers.CoverDecision.Show).color
        )

        // Instagram light vs dark
        val igLight = state(
            activePackage = TabCovers.INSTAGRAM_PACKAGE,
            enabledPackages = setOf(TabCovers.INSTAGRAM_PACKAGE),
            nodes = listOf(instagramReelsNode()),
            isNightMode = false
        )
        assertEquals(
            TabCovers.COLOR_WHITE,
            (TabCovers.decide(igLight) as TabCovers.CoverDecision.Show).color
        )
        assertEquals(
            TabCovers.COLOR_INSTAGRAM_DARK,
            (TabCovers.decide(igLight.copy(isNightMode = true)) as TabCovers.CoverDecision.Show).color
        )
        assertEquals(
            TabCovers.COLOR_INSTAGRAM_DARK,
            (TabCovers.decide(igLight.copy(isNightMode = false, darkSurfaceActive = true)) as TabCovers.CoverDecision.Show).color
        )
    }

    @Test
    fun bareViewIdStripsOnlyMatchingPackagePrefix() {
        assertEquals("clips_tab", TabCovers.bareViewId("com.instagram.android:id/clips_tab", TabCovers.INSTAGRAM_PACKAGE))
        assertNull(TabCovers.bareViewId("com.other.app:id/clips_tab", TabCovers.INSTAGRAM_PACKAGE))
        assertNull(TabCovers.bareViewId(null, TabCovers.INSTAGRAM_PACKAGE))
    }
}
