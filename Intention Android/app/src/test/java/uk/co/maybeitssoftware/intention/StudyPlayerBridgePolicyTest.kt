package uk.co.maybeitssoftware.intention

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StudyPlayerBridgePolicyTest {

    private val playerOrigin = "https://maybeitssoftware.co.uk"

    @Test
    fun enforcesExactPlayerOriginAndMainFrame() {
        assertTrue(StudyPlayerBridgePolicy.isTrustedCaller(playerOrigin, isMainFrame = true, expectedOrigin = playerOrigin))
        assertTrue(
            StudyPlayerBridgePolicy.isTrustedCaller(
                "HTTPS://MAYBEITSSOFTWARE.CO.UK:443",
                isMainFrame = true,
                expectedOrigin = playerOrigin
            )
        )

        // Any subframe is rejected — even on the exact player origin.
        assertFalse(StudyPlayerBridgePolicy.isTrustedCaller(playerOrigin, isMainFrame = false, expectedOrigin = playerOrigin))

        // Cross-origin embeds (YouTube) and lookalike/downgraded origins are rejected.
        for (badOrigin in listOf(
            "https://www.youtube-nocookie.com",
            "https://www.youtube.com",
            "https://evil.example",
            "http://maybeitssoftware.co.uk",
            "https://sub.maybeitssoftware.co.uk",
            "https://maybeitssoftware.co.uk.evil.example",
            "https://maybeitssoftware.co.uk:8443",
            "https://evil@maybeitssoftware.co.uk",
            "https://maybeitssoftware.co.uk/intention-study-player/",
            "https://maybeitssoftware.co.uk.",
            "null",
            "about:blank",
            "file://",
            "",
            null
        )) {
            assertFalse(
                "Expected untrusted origin to be rejected: $badOrigin",
                StudyPlayerBridgePolicy.isTrustedCaller(badOrigin, isMainFrame = true, expectedOrigin = playerOrigin)
            )
        }
    }

    @Test
    fun openFallbackUrlAcceptsOnlyHttpsYouTubeVideoUrls() {
        assertEquals(
            "https://www.youtube.com/watch?v=osLec900001",
            StudyPlayerBridgePolicy.validateFallbackUrl("https://www.youtube.com/watch?v=osLec900001")
        )
        assertEquals(
            "https://www.youtube.com/watch?v=osLec900001&list=PL_OS_2026",
            StudyPlayerBridgePolicy.validateFallbackUrl("https://www.youtube.com/watch?v=osLec900001&list=PL_OS_2026")
        )
        assertEquals(
            "https://www.youtube.com/watch?v=osLec900001",
            StudyPlayerBridgePolicy.validateFallbackUrl("https://youtu.be/osLec900001")
        )
        assertEquals(
            "https://www.youtube.com/watch?v=osLec900001",
            StudyPlayerBridgePolicy.validateFallbackUrl("https://m.youtube.com/watch?v=osLec900001")
        )
        assertEquals(
            "https://www.youtube.com/watch?v=osLec900001",
            StudyPlayerBridgePolicy.validateFallbackUrl("https://music.youtube.com/watch?v=osLec900001")
        )
        assertEquals(
            "https://www.youtube.com/shorts/sh99abcd123",
            StudyPlayerBridgePolicy.validateFallbackUrl("https://www.youtube.com/shorts/sh99abcd123")
        )
        assertEquals(
            "https://www.youtube.com/watch?v=liveVid_999",
            StudyPlayerBridgePolicy.validateFallbackUrl("https://www.youtube.com/live/liveVid_999")
        )
        assertEquals(
            "https://www.youtube.com/watch?v=osLec900001",
            StudyPlayerBridgePolicy.validateFallbackUrl("https://www.youtube-nocookie.com/embed/osLec900001")
        )

        // Reject HTTP, scheme-less, non-YouTube hosts, userinfo/port tricks,
        // non-video YouTube routes, and non-web schemes.
        for (badUrl in listOf(
            "http://www.youtube.com/watch?v=osLec900001",
            "http://youtu.be/osLec900001",
            "www.youtube.com/watch?v=osLec900001",
            "youtu.be/osLec900001",
            "//www.youtube.com/watch?v=osLec900001",
            "https://evil.example/watch?v=osLec900001",
            "https://youtube.com.evil.example/watch?v=osLec900001",
            "https://evil-youtube.com/watch?v=osLec900001",
            "https://evil.example@www.youtube.com/watch?v=osLec900001",
            "https://www.youtube.com:8443/watch?v=osLec900001",
            "https://www.youtube.com./watch?v=osLec900001",
            "https://www.youtube.com/",
            "https://www.youtube.com/@mitocw",
            "https://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw",
            "https://www.youtube.com/results?search_query=lecture",
            "https://www.youtube.com/redirect?q=https://evil.example",
            "https://youtu.be/osLec900001.",
            "https://www.youtube.com/watch?v=osLec900001\nhttps://evil.example",
            "javascript:alert(1)",
            "intent://www.youtube.com/watch?v=osLec900001#Intent;scheme=https;end",
            "file:///data/data/uk.co.maybeitssoftware.intention/shared_prefs/intention_prefs.xml",
            "data:text/html,<script>alert(1)</script>",
            "",
            null
        )) {
            assertNull(
                "Expected fallback URL to be rejected: $badUrl",
                StudyPlayerBridgePolicy.validateFallbackUrl(badUrl)
            )
        }
    }

    @Test
    fun allowsOnlyRequiredBridgeOperationsAndRejectsAllPrivilegedOps() {
        val getPayload = StudyPlayerBridgePolicy.parseBridgeRequest("""{"id":"sp_1","op":"getSharedPayload"}""")
        assertEquals(StudyPlayerBridgePolicy.BridgeRequest.GetSharedPayload("sp_1"), getPayload)

        // getSharedPayload requires an id to reply to.
        assertTrue(
            StudyPlayerBridgePolicy.parseBridgeRequest("""{"op":"getSharedPayload"}""")
                is StudyPlayerBridgePolicy.BridgeRequest.Rejected
        )

        val playOn = StudyPlayerBridgePolicy.parseBridgeRequest(
            """{"op":"setPlaybackActive","active":true,"videoId":"osLec900001","domain":"youtube.com"}"""
        )
        assertEquals(
            StudyPlayerBridgePolicy.BridgeRequest.SetPlaybackActive(true, "osLec900001", "youtube.com"),
            playOn
        )
        val playOnUnblocked = StudyPlayerBridgePolicy.parseBridgeRequest(
            """{"op":"setPlaybackActive","active":true,"videoId":"osLec900001","domain":""}"""
        )
        assertEquals(
            StudyPlayerBridgePolicy.BridgeRequest.SetPlaybackActive(true, "osLec900001", ""),
            playOnUnblocked
        )
        val playOff = StudyPlayerBridgePolicy.parseBridgeRequest(
            """{"op":"setPlaybackActive","active":false,"videoId":"ignored","domain":"ignored"}"""
        )
        assertEquals(
            StudyPlayerBridgePolicy.BridgeRequest.SetPlaybackActive(false, "", ""),
            playOff
        )
        assertTrue(
            StudyPlayerBridgePolicy.parseBridgeRequest(
                """{"op":"setPlaybackActive","active":true,"videoId":"../bad","domain":"youtube.com"}"""
            ) is StudyPlayerBridgePolicy.BridgeRequest.Rejected
        )
        assertTrue(
            StudyPlayerBridgePolicy.parseBridgeRequest(
                """{"op":"setPlaybackActive","active":true,"videoId":"osLec900001","domain":"instagram.com"}"""
            ) is StudyPlayerBridgePolicy.BridgeRequest.Rejected
        )

        assertEquals(
            StudyPlayerBridgePolicy.BridgeRequest.ClosePlayer,
            StudyPlayerBridgePolicy.parseBridgeRequest("""{"op":"closePlayer"}""")
        )

        val fallbackOk = StudyPlayerBridgePolicy.parseBridgeRequest(
            """{"id":"sp_2","op":"openFallbackUrl","url":"https://youtu.be/osLec900001"}"""
        )
        assertEquals(
            StudyPlayerBridgePolicy.BridgeRequest.OpenFallbackUrl("sp_2", "https://www.youtube.com/watch?v=osLec900001"),
            fallbackOk
        )
        assertTrue(
            StudyPlayerBridgePolicy.parseBridgeRequest(
                """{"id":"sp_3","op":"openFallbackUrl","url":"http://www.youtube.com/watch?v=osLec900001"}"""
            ) is StudyPlayerBridgePolicy.BridgeRequest.Rejected
        )
        assertTrue(
            StudyPlayerBridgePolicy.parseBridgeRequest(
                """{"id":"sp_4","op":"openFallbackUrl","url":"https://evil.example/phish"}"""
            ) is StudyPlayerBridgePolicy.BridgeRequest.Rejected
        )

        // All storage, billing, app-management, uninstall, usage, and alarm ops must be rejected.
        for (forbiddenOp in listOf(
            "getStorage",
            "setStorage",
            "billingProducts",
            "billingPurchase",
            "billingRestore",
            "billingRedeem",
            "billingAccountToken",
            "billingStatus",
            "billingManage",
            "getInstalledApps",
            "launchApp",
            "openUrlInBrowser",
            "requestUninstall",
            "hasUsageAccess",
            "openUsageAccessSettings",
            "getAppUsageStats",
            "getAppUsageHistory",
            "createAlarm",
            "clearAlarm",
            "unknownOp",
            ""
        )) {
            val req = StudyPlayerBridgePolicy.parseBridgeRequest(
                JSONObject().put("id", "sp_bad").put("op", forbiddenOp).toString()
            )
            assertTrue(
                "Expected op '$forbiddenOp' to be rejected",
                req is StudyPlayerBridgePolicy.BridgeRequest.Rejected
            )
            assertEquals("sp_bad", (req as StudyPlayerBridgePolicy.BridgeRequest.Rejected).id)
        }

        assertTrue(StudyPlayerBridgePolicy.parseBridgeRequest(null) is StudyPlayerBridgePolicy.BridgeRequest.Rejected)
        assertTrue(StudyPlayerBridgePolicy.parseBridgeRequest("not-json") is StudyPlayerBridgePolicy.BridgeRequest.Rejected)
    }

    @Test
    fun enforcesEmptyStorageAllowlist() {
        assertTrue(StudyPlayerBridgePolicy.ALLOWED_STORAGE_READ_KEYS.isEmpty())
        assertTrue(StudyPlayerBridgePolicy.ALLOWED_STORAGE_WRITE_KEYS.isEmpty())

        assertTrue(
            StudyPlayerBridgePolicy.filterAllowedStorageReadKeys(
                """["apiKey","entitlement","blockedDomains","blockedApps","activeSessions","userContext"]"""
            ).isEmpty()
        )
        assertTrue(StudyPlayerBridgePolicy.filterAllowedStorageReadKeys("apiKey").isEmpty())
        assertTrue(StudyPlayerBridgePolicy.filterAllowedStorageReadKeys("""{"blockedDomains":[]}""").isEmpty())

        val filteredWrite = StudyPlayerBridgePolicy.filterAllowedStorageWriteItems(
            """{"blockedDomains":[],"blockedApps":[],"entitlement":{"active":true},"apiKey":"x"}"""
        )
        assertEquals(0, filteredWrite.length())
    }

    @Test
    fun allowsExplicitBackgroundMessageAllowlistAndRejectsAllOthers() {
        val allowedPayloads = listOf(
            JSONObject().put("action", "evaluateStudyPlayerLink").put("url", "https://youtu.be/osLec900001"),
            JSONObject().put("action", "chat").put("mode", "gate").put("domain", "youtube.com").put("isApp", false).put("studyPlayer", true),
            JSONObject().put("action", "chat").put("mode", "checkin").put("domain", "com.google.android.youtube").put("isApp", false).put("studyPlayer", true),
            JSONObject().put("action", "judgeYouTubeVideo").put("domain", "youtube.com").put("url", "https://www.youtube.com/watch?v=osLec900001"),
            JSONObject().put("action", "claimStudyPass").put("domain", "youtube.com").put("scopeKey", "yt:video:osLec900001"),
            JSONObject().put("action", "intentionGrant").put("domain", "youtube.com").put("minutes", 10).put("reason", "watching lecture"),
            JSONObject().put("action", "getExtension").put("domain", "youtube.com").put("videoDurationSeconds", 3600),
            JSONObject().put("action", "extendSession").put("domain", "youtube.com").put("minutes", 20),
            JSONObject().put("action", "endSession").put("domain", "youtube.com").put("reason", "fulfilled"),
            JSONObject().put("action", "promoteStudyPlayerFallback").put("domain", "youtube.com").put("url", "https://www.youtube.com/watch?v=osLec900001"),
            JSONObject().put("action", "getFocusState"),
            JSONObject().put("action", "requestFocusEarlyExit"),
            JSONObject().put("action", "stopFocusSession").put("reason", "urgent call"),
            JSONObject().put("action", "getStatsForDomain").put("domain", "youtube.com"),
            JSONObject().put("action", "getAccess"),
            JSONObject().put("action", "reportMessage").put("text", "coach text").put("note", "note")
        )

        for (payload in allowedPayloads) {
            val decision = StudyPlayerBridgePolicy.classifyRuntimeMessage(payload)
            assertTrue(
                "Expected action '${payload.getString("action")}' to be forwarded, got $decision",
                decision is StudyPlayerBridgePolicy.RuntimeDecision.ForwardToBackground
            )
        }

        // Native actions handled directly by StudyPlayerActivity.
        assertEquals(
            StudyPlayerBridgePolicy.RuntimeDecision.OpenOptions("settings"),
            StudyPlayerBridgePolicy.classifyRuntimeMessage(JSONObject().put("action", "openOptions").put("section", "settings"))
        )
        assertEquals(
            StudyPlayerBridgePolicy.RuntimeDecision.OpenOptions(null),
            StudyPlayerBridgePolicy.classifyRuntimeMessage(JSONObject().put("action", "openOptions"))
        )
        assertTrue(
            StudyPlayerBridgePolicy.classifyRuntimeMessage(JSONObject().put("action", "openOptions").put("section", "../evil"))
                is StudyPlayerBridgePolicy.RuntimeDecision.Reject
        )
        assertEquals(
            StudyPlayerBridgePolicy.RuntimeDecision.ClosePlayer,
            StudyPlayerBridgePolicy.classifyRuntimeMessage(JSONObject().put("action", "closeCurrentTab"))
        )

        // Every privileged or unrelated background action must be rejected.
        for (forbiddenAction in listOf(
            "getConfig",
            "saveSettings",
            "saveSetup",
            "importBlocklist",
            "saveEntitlement",
            "mergeEntitlement",
            "applySettingChange",
            "cancelPendingChange",
            "getLeaveState",
            "beginLeave",
            "completeRemoval",
            "listChatLogs",
            "clearChatLogs",
            "clearChatHistory",
            "getHistory",
            "clearCoachObservations",
            "startFocusSession",
            "skipFocusBreak",
            "saveFocusPresets",
            "addPlannedEvent",
            "removePlannedEvent",
            "appInstalled",
            "appsInstalled",
            "addNewAppIntention",
            "dismissNewAppPrompt",
            "reconcileSessions",
            "fetchYouTubePlaylist",
            "getStatsSummary",
            "getUsageLog",
            "getSiteVisits",
            "checkPageMatch",
            "getBlockInfo",
            "getSession",
            ""
        )) {
            val decision = StudyPlayerBridgePolicy.classifyRuntimeMessage(JSONObject().put("action", forbiddenAction))
            assertTrue(
                "Expected background action '$forbiddenAction' to be rejected",
                decision is StudyPlayerBridgePolicy.RuntimeDecision.Reject
            )
        }
    }

    @Test
    fun hardensChatSessionAndDomainScopedActions() {
        // Chat enforces studyPlayer=true and isApp=false, and blocks settings_gate / context modes.
        val chatOk = StudyPlayerBridgePolicy.classifyRuntimeMessage(
            JSONObject().put("action", "chat").put("mode", "gate").put("domain", "youtube.com").put("studyPlayer", false)
        ) as StudyPlayerBridgePolicy.RuntimeDecision.ForwardToBackground
        val forwardedChat = JSONObject(chatOk.messageJson)
        assertTrue(forwardedChat.getBoolean("studyPlayer"))
        assertFalse(forwardedChat.getBoolean("isApp"))

        assertTrue(
            StudyPlayerBridgePolicy.classifyRuntimeMessage(
                JSONObject().put("action", "chat").put("mode", "settings_gate").put("domain", "youtube.com")
            ) is StudyPlayerBridgePolicy.RuntimeDecision.Reject
        )
        assertTrue(
            StudyPlayerBridgePolicy.classifyRuntimeMessage(
                JSONObject().put("action", "chat").put("mode", "context").put("domain", "youtube.com")
            ) is StudyPlayerBridgePolicy.RuntimeDecision.Reject
        )
        assertTrue(
            StudyPlayerBridgePolicy.classifyRuntimeMessage(
                JSONObject().put("action", "chat").put("mode", "gate").put("domain", "youtube.com").put("changeType", "unblock_site")
            ) is StudyPlayerBridgePolicy.RuntimeDecision.Reject
        )
        assertTrue(
            StudyPlayerBridgePolicy.classifyRuntimeMessage(
                JSONObject().put("action", "chat").put("mode", "gate").put("domain", "youtube.com").put("isApp", true)
            ) is StudyPlayerBridgePolicy.RuntimeDecision.Reject
        )
        assertTrue(
            StudyPlayerBridgePolicy.classifyRuntimeMessage(
                JSONObject().put("action", "chat").put("mode", "gate").put("domain", "instagram.com")
            ) is StudyPlayerBridgePolicy.RuntimeDecision.Reject
        )

        // intentionGrant and session actions enforce studyPlayer=true and YouTube-only targets.
        val grantOk = StudyPlayerBridgePolicy.classifyRuntimeMessage(
            JSONObject().put("action", "intentionGrant").put("domain", "com.google.android.youtube").put("minutes", 5)
        ) as StudyPlayerBridgePolicy.RuntimeDecision.ForwardToBackground
        val forwardedGrant = JSONObject(grantOk.messageJson)
        assertTrue(forwardedGrant.getBoolean("studyPlayer"))
        assertFalse(forwardedGrant.getBoolean("isApp"))

        assertTrue(
            StudyPlayerBridgePolicy.classifyRuntimeMessage(
                JSONObject().put("action", "intentionGrant").put("domain", "youtube.com").put("isApp", true)
            ) is StudyPlayerBridgePolicy.RuntimeDecision.Reject
        )
        for (action in listOf("intentionGrant", "claimStudyPass", "getExtension", "extendSession", "endSession", "judgeYouTubeVideo", "promoteStudyPlayerFallback", "getStatsForDomain")) {
            assertTrue(
                "Expected non-YouTube domain rejected for $action",
                StudyPlayerBridgePolicy.classifyRuntimeMessage(
                    JSONObject().put("action", action).put("domain", "reddit.com")
                ) is StudyPlayerBridgePolicy.RuntimeDecision.Reject
            )
            assertTrue(
                "Expected non-YouTube app package rejected for $action",
                StudyPlayerBridgePolicy.classifyRuntimeMessage(
                    JSONObject().put("action", action).put("domain", "com.instagram.android")
                ) is StudyPlayerBridgePolicy.RuntimeDecision.Reject
            )
        }
    }

    @Test
    fun stripsEntitlementBearerTokenFromGetAccessResponse() {
        val raw = JSONObject()
            .put("route", "hosted")
            .put("balanceCredits", 420)
            .put("lowCredit", false)
            .put("entitlement", JSONObject().put("active", true).put("token", "secret-bearer-token"))
            .toString()

        val sanitized = StudyPlayerBridgePolicy.sanitizeBackgroundResponse("getAccess", raw) as? JSONObject
        assertNotNull(sanitized)
        assertFalse(sanitized!!.has("entitlement"))
        assertEquals("hosted", sanitized.getString("route"))
        assertEquals(420, sanitized.getInt("balanceCredits"))
        assertFalse(sanitized.getBoolean("lowCredit"))

        // Other responses pass through untouched.
        val evalRaw = JSONObject().put("ok", true).put("decision", "allow").toString()
        val evalParsed = StudyPlayerBridgePolicy.sanitizeBackgroundResponse("evaluateStudyPlayerLink", evalRaw) as? JSONObject
        assertNotNull(evalParsed)
        assertEquals("allow", evalParsed!!.getString("decision"))

        assertEquals(JSONObject.NULL, StudyPlayerBridgePolicy.sanitizeBackgroundResponse("getAccess", null))
        assertEquals(JSONObject.NULL, StudyPlayerBridgePolicy.sanitizeBackgroundResponse("getAccess", "not-json"))
    }
}
