package uk.co.maybeitssoftware.intention

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StudyPlayerLinkTest {

    @Test
    fun extractsStandardYouTubeFormatsFromSharedText() {
        val shortLink = StudyPlayerLink.extractFromSharedText(
            "Watch this lecture! https://youtu.be/osLec900001?si=xyz&t=1m30s."
        )
        assertNotNull(shortLink)
        assertEquals("osLec900001", shortLink!!.videoId)
        assertEquals("https://www.youtube.com/watch?v=osLec900001", shortLink.canonicalUrl)
        assertEquals(90, shortLink.startSeconds)
        assertFalse(shortLink.isShort)

        val mobileWatch = StudyPlayerLink.extractFromSharedText(
            "MIT 6.828 (https://m.youtube.com/watch?v=abcDEF12345&list=PL_OS_2026&start=120)"
        )
        assertNotNull(mobileWatch)
        assertEquals("abcDEF12345", mobileWatch!!.videoId)
        assertEquals("PL_OS_2026", mobileWatch.playlistId)
        assertEquals("https://www.youtube.com/watch?v=abcDEF12345&list=PL_OS_2026", mobileWatch.canonicalUrl)
        assertEquals(120, mobileWatch.startSeconds)
        assertFalse(mobileWatch.isShort)

        val live = StudyPlayerLink.extractFromSharedText("https://www.youtube.com/live/liveVid_999?feature=share")
        assertNotNull(live)
        assertEquals("liveVid_999", live!!.videoId)
        assertEquals("https://www.youtube.com/watch?v=liveVid_999", live.canonicalUrl)

        val music = StudyPlayerLink.extractFromSharedText("https://music.youtube.com/watch?v=musicVid123")
        assertNotNull(music)
        assertEquals("musicVid123", music!!.videoId)
    }

    @Test
    fun preservesShortsIdentityAndStripsAutoMixPlaylists() {
        val shortVideo = StudyPlayerLink.extractFromSharedText("https://www.youtube.com/shorts/sh99abcd123?feature=share")
        assertNotNull(shortVideo)
        assertEquals("sh99abcd123", shortVideo!!.videoId)
        assertTrue(shortVideo.isShort)
        assertEquals("https://www.youtube.com/shorts/sh99abcd123", shortVideo.canonicalUrl)

        val autoMix = StudyPlayerLink.extractFromSharedText(
            "https://www.youtube.com/watch?v=abc12345678&list=RDabc12345678"
        )
        assertNotNull(autoMix)
        assertNull(autoMix!!.playlistId)
        assertEquals("https://www.youtube.com/watch?v=abc12345678", autoMix.canonicalUrl)
    }

    @Test
    fun fallsBackToSubjectWhenSharedTextHasNoUrl() {
        val parsed = StudyPlayerLink.extractFromSharedText(
            "Thought you might like this lecture",
            subject = "https://youtu.be/subjVid1234"
        )
        assertNotNull(parsed)
        assertEquals("subjVid1234", parsed!!.videoId)
    }

    @Test
    fun rejectsFeedsChannelsSearchesAndNonYouTubeLinks() {
        assertNull(StudyPlayerLink.extractFromSharedText("https://www.youtube.com/"))
        assertNull(StudyPlayerLink.extractFromSharedText("https://www.youtube.com/@3blue1brown"))
        assertNull(StudyPlayerLink.extractFromSharedText("https://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw"))
        assertNull(StudyPlayerLink.extractFromSharedText("https://www.youtube.com/results?search_query=rust+async"))
        assertNull(StudyPlayerLink.extractFromSharedText("https://www.youtube.com/playlist?list=PL_OS_2026"))
        assertNull(StudyPlayerLink.extractFromSharedText("https://instagram.com/reel/abc123"))
        assertNull(StudyPlayerLink.extractFromSharedText("javascript:alert(1)"))
        assertNull(StudyPlayerLink.extractFromSharedText("just plain text without links"))
    }

    @Test
    fun parsesTimestampsCleanly() {
        assertEquals(0, StudyPlayerLink.parseTimestamp(null))
        assertEquals(0, StudyPlayerLink.parseTimestamp(""))
        assertEquals(45, StudyPlayerLink.parseTimestamp("45"))
        assertEquals(45, StudyPlayerLink.parseTimestamp("45s"))
        assertEquals(135, StudyPlayerLink.parseTimestamp("2m15s"))
        assertEquals(3930, StudyPlayerLink.parseTimestamp("1h5m30s"))
        assertEquals(86_400, StudyPlayerLink.parseTimestamp("999999"))
        assertEquals(0, StudyPlayerLink.parseTimestamp("not-a-time"))
    }

    @Test
    fun buildsPrivacyEnhancedEmbedUrlAndRejectsBadIds() {
        val url = StudyPlayerLink.buildEmbedUrl("osLec900001", "https://maybeitssoftware.co.uk", 75)
        assertNotNull(url)
        assertTrue(url!!.startsWith("https://www.youtube-nocookie.com/embed/osLec900001?"))
        assertTrue(url.contains("enablejsapi=1"))
        assertTrue(url.contains("rel=0"))
        assertTrue(url.contains("modestbranding=1"))
        assertTrue(url.contains("origin=https%3A%2F%2Fmaybeitssoftware.co.uk"))
        assertTrue(url.contains("start=75"))

        assertNull(StudyPlayerLink.buildEmbedUrl("../bad", "https://maybeitssoftware.co.uk"))
        assertNull(StudyPlayerLink.buildEmbedUrl("", "https://maybeitssoftware.co.uk"))
    }

    @Test
    fun enforcesStrictEmbedNavigationPinning() {
        val origin = "https://maybeitssoftware.co.uk"
        val videoId = "osLec900001"

        // Main frame only stays on our local study-player path.
        assertTrue(StudyPlayerLink.isAllowedEmbedNavigation(
            "$origin/intention-study-player/study-player.html?url=https%3A%2F%2Fyoutu.be%2F$videoId",
            isMainFrame = true, currentVideoId = videoId, playerOrigin = origin
        ))
        assertFalse(StudyPlayerLink.isAllowedEmbedNavigation(
            "https://www.youtube.com/watch?v=$videoId",
            isMainFrame = true, currentVideoId = videoId, playerOrigin = origin
        ))
        assertFalse(StudyPlayerLink.isAllowedEmbedNavigation(
            "$origin/privacy",
            isMainFrame = true, currentVideoId = videoId, playerOrigin = origin
        ))

        // Subframe only loads about:blank or the exact active video's nocookie embed.
        assertTrue(StudyPlayerLink.isAllowedEmbedNavigation(
            "about:blank", isMainFrame = false, currentVideoId = videoId, playerOrigin = origin
        ))
        assertTrue(StudyPlayerLink.isAllowedEmbedNavigation(
            "https://www.youtube-nocookie.com/embed/$videoId?enablejsapi=1&rel=0",
            isMainFrame = false, currentVideoId = videoId, playerOrigin = origin
        ))
        assertFalse(StudyPlayerLink.isAllowedEmbedNavigation(
            "https://www.youtube-nocookie.com/embed/different99?enablejsapi=1",
            isMainFrame = false, currentVideoId = videoId, playerOrigin = origin
        ))
        assertFalse(StudyPlayerLink.isAllowedEmbedNavigation(
            "https://www.youtube.com/watch?v=$videoId",
            isMainFrame = false, currentVideoId = videoId, playerOrigin = origin
        ))
        assertFalse(StudyPlayerLink.isAllowedEmbedNavigation(
            "https://www.youtube.com/shorts/sh99abcd123",
            isMainFrame = false, currentVideoId = videoId, playerOrigin = origin
        ))
        assertFalse(StudyPlayerLink.isAllowedEmbedNavigation(
            "https://www.youtube-nocookie.com/embed/$videoId",
            isMainFrame = false, currentVideoId = "", playerOrigin = origin
        ))
    }

    @Test
    fun resolvesSafeLocalAssetsAndBlocksTraversal() {
        val host = "maybeitssoftware.co.uk"
        assertEquals(
            "study-player.html",
            StudyPlayerLink.assetPathForLocalUrl("https://$host/intention-study-player/study-player.html?url=abc", host)
        )
        assertEquals(
            "fonts/Arvo-Regular.woff2",
            StudyPlayerLink.assetPathForLocalUrl("https://$host/intention-study-player/fonts/Arvo-Regular.woff2", host)
        )
        assertNull(StudyPlayerLink.assetPathForLocalUrl("https://$host/intention-study-player/../secret.txt", host))
        assertNull(StudyPlayerLink.assetPathForLocalUrl("https://$host/intention-study-player/config.json", host))
        assertNull(StudyPlayerLink.assetPathForLocalUrl("http://$host/intention-study-player/study-player.html", host))
        assertNull(StudyPlayerLink.assetPathForLocalUrl("https://evil.example/intention-study-player/study-player.html", host))
        assertNull(StudyPlayerLink.assetPathForLocalUrl("https://www.youtube-nocookie.com/embed/osLec900001", host))
    }

    @Test
    fun distinguishesInAppStudyPlayerSessionsFromNativeTargetSessions() {
        val inApp = JSONObject()
            .put("domain", "youtube.com")
            .put("surface", "study_player")
            .put("intervalMinutes", 60)
        val promoted = JSONObject()
            .put("domain", "youtube.com")
            .put("intervalMinutes", 60)

        assertTrue(StudyPlayerLink.isInAppPlayerSession("study_player:youtube.com", inApp))
        assertTrue(StudyPlayerLink.isInAppPlayerSession("study_player:com.google.android.youtube", null))
        assertTrue(StudyPlayerLink.isInAppPlayerSession("target:youtube.com", inApp))
        assertFalse(StudyPlayerLink.isInAppPlayerSession("target:youtube.com", promoted))

        // ForegroundPass.rebase leaves study_player sessions untouched.
        val now = 1_700_000_000_000L
        val sessions = JSONObject().put(
            "study_player:youtube.com",
            JSONObject()
                .put("domain", "youtube.com")
                .put("surface", "study_player")
                .put("startTime", now - 60_000L)
                .put("intervalMinutes", 60)
        )
        val alarms = ForegroundPass.rebase(sessions, jumpMs = 30_000L, now = now)
        assertTrue(alarms.isEmpty())
    }

    @Test
    fun encodedTraversalAndOtherHostRequestsAreNotServedOrFetched() {
        val host = "maybeitssoftware.co.uk"
        assertNull(StudyPlayerLink.assetPathForLocalUrl("https://$host/intention-study-player/%2e%2e/x.js", host))
        assertNull(StudyPlayerLink.assetPathForLocalUrl("https://$host/intention-study-player/%2E%2E%2Fx.js", host))
        assertTrue(StudyPlayerLink.isPlayerHost("https://$host/anything", host))
        assertTrue(StudyPlayerLink.isPlayerHost("https://MAYBEITSSOFTWARE.co.uk/x", host))
        assertFalse(StudyPlayerLink.isPlayerHost("https://www.youtube-nocookie.com/embed/x", host))
        assertFalse(StudyPlayerLink.isPlayerHost("http://$host/x", host))
        assertFalse(StudyPlayerLink.isPlayerHost(null, host))
    }
}
