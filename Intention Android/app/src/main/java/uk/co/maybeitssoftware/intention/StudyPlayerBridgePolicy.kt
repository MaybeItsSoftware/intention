package uk.co.maybeitssoftware.intention

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.net.URI

/**
 * Pure security policy for [StudyPlayerActivity]'s `WebMessageListener` bridge.
 *
 * Kept free of Android framework calls so every origin check, operation
 * allowlist, storage restriction, runtime message allowlist, and fallback URL
 * rule runs directly in local JVM unit tests.
 */
object StudyPlayerBridgePolicy {

    const val BRIDGE_OBJECT_NAME = "IntentionStudyPlayerPort"

    val ALLOWED_BRIDGE_OPS: Set<String> = setOf(
        "getSharedPayload",
        "setPlaybackActive",
        "closePlayer",
        "openFallbackUrl",
        "sendMessage"
    )

    /**
     * Explicit allowlist of `chrome.runtime.sendMessage` actions that
     * `study-player.html` (including `gate-ui.js` and `report.js`) is allowed
     * to forward to `BackgroundJsHelper`. Everything else — including
     * `getConfig`, `saveSettings`, `saveSetup`, `importBlocklist`,
     * `saveEntitlement`, `mergeEntitlement`, `applySettingChange`,
     * `beginLeave`, `completeRemoval`, and chat log access — is rejected.
     */
    val ALLOWED_BACKGROUND_ACTIONS: Set<String> = setOf(
        "evaluateStudyPlayerLink",
        "chat",
        "judgeYouTubeVideo",
        "claimStudyPass",
        "intentionGrant",
        "getExtension",
        "extendSession",
        "endSession",
        "promoteStudyPlayerFallback",
        "getFocusState",
        "requestFocusEarlyExit",
        "stopFocusSession",
        "getStatsForDomain",
        "getAccess",
        "reportMessage"
    )

    val ALLOWED_CHAT_MODES: Set<String> = setOf("gate", "checkin")

    val ALLOWED_OPTIONS_SECTIONS: Set<String> = setOf(
        "today",
        "intentions",
        "coach",
        "settings",
        "unlock",
        "blocking",
        "activity"
    )

    /**
     * `study-player.js` (and every script loaded by `study-player.html`) does
     * not read or write `chrome.storage.local` directly; all state goes
     * through the allowlisted background actions above. Both key sets stay
     * empty so no storage key is ever exposed to the player WebView.
     */
    val ALLOWED_STORAGE_READ_KEYS: Set<String> = emptySet()
    val ALLOWED_STORAGE_WRITE_KEYS: Set<String> = emptySet()

    private val DOMAIN_SCOPED_ACTIONS: Set<String> = setOf(
        "chat",
        "judgeYouTubeVideo",
        "claimStudyPass",
        "intentionGrant",
        "getExtension",
        "extendSession",
        "endSession",
        "promoteStudyPlayerFallback",
        "getStatsForDomain"
    )

    private val STUDY_PLAYER_SESSION_ACTIONS: Set<String> = setOf(
        "chat",
        "claimStudyPass",
        "intentionGrant",
        "getExtension",
        "extendSession",
        "endSession"
    )

    private val VIDEO_ID_RE = Regex("^[A-Za-z0-9_-]{3,32}$")
    private val TRAILING_PUNCTUATION = setOf('.', ',', ';', ':', '!', '?', ')', ']', '>', '\'', '"')
    private val YOUTUBE_HOSTS = setOf(
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
        "www.youtu.be",
        "youtube-nocookie.com",
        "www.youtube-nocookie.com"
    )

    sealed class RuntimeDecision {
        data class ForwardToBackground(
            val action: String,
            val messageJson: String,
            val stripEntitlementFromResponse: Boolean = false
        ) : RuntimeDecision()

        data class OpenOptions(val section: String?) : RuntimeDecision()
        object ClosePlayer : RuntimeDecision()
        data class Reject(val reason: String) : RuntimeDecision()
    }

    sealed class BridgeRequest {
        data class GetSharedPayload(val id: String) : BridgeRequest()
        data class SetPlaybackActive(
            val active: Boolean,
            val videoId: String,
            val domain: String
        ) : BridgeRequest()

        object ClosePlayer : BridgeRequest()
        data class OpenFallbackUrl(val id: String?, val safeUrl: String) : BridgeRequest()
        data class SendMessage(val id: String?, val decision: RuntimeDecision) : BridgeRequest()
        data class Rejected(val id: String?, val reason: String) : BridgeRequest()
    }

    /**
     * Defense-in-depth caller check on top of WebViewCompat's
     * `allowedOriginRules`: requires both the exact HTTPS [expectedOrigin] and
     * `isMainFrame == true`.
     */
    fun isTrustedCaller(
        sourceOrigin: String?,
        isMainFrame: Boolean,
        expectedOrigin: String
    ): Boolean {
        if (!isMainFrame) return false
        val src = parseOrigin(sourceOrigin) ?: return false
        val expected = parseOrigin(expectedOrigin) ?: return false
        return src == expected
    }

    private data class Origin(val scheme: String, val host: String, val port: Int)

    private fun parseOrigin(raw: String?): Origin? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() || it.code < 0x20 || it.code == 0x7f }) {
            return null
        }
        val uri = try {
            URI(trimmed)
        } catch (e: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "https") return null
        if (uri.userInfo != null) return null
        val rawHost = uri.host?.lowercase() ?: return null
        if (rawHost.isEmpty() || rawHost.endsWith('.')) return null
        if (!uri.rawPath.isNullOrEmpty() || uri.rawQuery != null || uri.rawFragment != null) return null
        val port = if (uri.port == 443) -1 else uri.port
        return Origin(scheme, rawHost, port)
    }

    /**
     * Accepts only explicit `https://` YouTube video URLs (no `http://`, no
     * scheme-less URLs, no userinfo/custom ports, no non-YouTube hosts, no
     * non-video YouTube pages such as home/channel/search/redirect). Returns
     * the canonical `https://www.youtube.com/...` URL, or null on rejection.
     */
    fun validateFallbackUrl(rawUrl: String?): String? {
        val raw = rawUrl?.trim().orEmpty()
        if (raw.isEmpty()) return null
        if (raw.any { it.isWhitespace() || it.code < 0x20 || it.code == 0x7f }) return null
        if (raw.last() in TRAILING_PUNCTUATION) return null
        if (!raw.startsWith("https://", ignoreCase = true)) return null

        val uri = try {
            URI(raw)
        } catch (e: Exception) {
            return null
        }
        if (!uri.scheme.equals("https", ignoreCase = true)) return null
        if (uri.userInfo != null) return null
        if (uri.port != -1 && uri.port != 443) return null
        val host = uri.host?.lowercase() ?: return null
        if (host.endsWith('.') || host !in YOUTUBE_HOSTS) return null

        val parsed = StudyPlayerLink.parseYouTubeVideoUrl(raw) ?: return null
        if (!parsed.canonicalUrl.startsWith("https://www.youtube.com/")) return null
        return parsed.canonicalUrl
    }

    fun isAllowedTargetDomain(domain: String?): Boolean {
        val clean = domain?.trim()?.lowercase()?.trimEnd('.') ?: return false
        if (clean.isEmpty()) return false
        return clean == "youtube.com" ||
            clean.endsWith(".youtube.com") ||
            clean == "youtu.be" ||
            clean.endsWith(".youtu.be") ||
            clean == "com.google.android.youtube"
    }

    /**
     * Filters storage read keys against [ALLOWED_STORAGE_READ_KEYS]. Since the
     * study player reads no storage keys directly, this always returns empty.
     */
    fun filterAllowedStorageReadKeys(keysJson: String?): List<String> {
        if (ALLOWED_STORAGE_READ_KEYS.isEmpty() || keysJson.isNullOrBlank()) return emptyList()
        val requested = mutableListOf<String>()
        try {
            when (val parsed = JSONTokener(keysJson).nextValue()) {
                is JSONArray -> {
                    for (i in 0 until parsed.length()) {
                        val key = parsed.optString(i, "")
                        if (key.isNotEmpty()) requested.add(key)
                    }
                }
                is JSONObject -> {
                    val iter = parsed.keys()
                    while (iter.hasNext()) requested.add(iter.next())
                }
                is String -> if (parsed.isNotEmpty()) requested.add(parsed)
            }
        } catch (e: Exception) {
            return emptyList()
        }
        return requested.filter { it in ALLOWED_STORAGE_READ_KEYS }.distinct()
    }

    /**
     * Filters storage write items against [ALLOWED_STORAGE_WRITE_KEYS]. Since
     * the study player writes no storage keys directly, this always returns an
     * empty object.
     */
    fun filterAllowedStorageWriteItems(itemsJson: String?): JSONObject {
        val out = JSONObject()
        if (ALLOWED_STORAGE_WRITE_KEYS.isEmpty() || itemsJson.isNullOrBlank()) return out
        try {
            val obj = JSONObject(itemsJson)
            val iter = obj.keys()
            while (iter.hasNext()) {
                val key = iter.next()
                if (key in ALLOWED_STORAGE_WRITE_KEYS) out.put(key, obj.get(key))
            }
        } catch (e: Exception) {
            return JSONObject()
        }
        return out
    }

    /**
     * Classifies and sanitizes a `chrome.runtime.sendMessage` payload from the
     * Study Player page against the explicit allowlist.
     */
    fun classifyRuntimeMessage(message: JSONObject?): RuntimeDecision {
        if (message == null) return RuntimeDecision.Reject("Missing message")
        val action = message.optString("action", "").trim()
        if (action.isEmpty()) return RuntimeDecision.Reject("Missing action")

        if (action == "closeCurrentTab") {
            return RuntimeDecision.ClosePlayer
        }

        if (action == "openOptions") {
            val rawSection = message.optString("section", "").trim()
            if (rawSection.isEmpty()) return RuntimeDecision.OpenOptions(null)
            return if (rawSection in ALLOWED_OPTIONS_SECTIONS) {
                RuntimeDecision.OpenOptions(rawSection)
            } else {
                RuntimeDecision.Reject("Disallowed options section: $rawSection")
            }
        }

        if (action !in ALLOWED_BACKGROUND_ACTIONS) {
            return RuntimeDecision.Reject("Disallowed action: $action")
        }

        if (action in DOMAIN_SCOPED_ACTIONS) {
            val domain = message.optString("domain", "")
            if (!isAllowedTargetDomain(domain)) {
                return RuntimeDecision.Reject("Disallowed target domain for $action")
            }
        }

        val sanitized = JSONObject(message.toString())

        if (action == "chat") {
            val mode = sanitized.optString("mode", "").trim()
            if (mode !in ALLOWED_CHAT_MODES) {
                return RuntimeDecision.Reject("Disallowed chat mode: $mode")
            }
            if (sanitized.has("changeType") || sanitized.has("currentValue") || sanitized.has("newValue")) {
                return RuntimeDecision.Reject("Settings gate fields are not allowed in Study Player")
            }
            if (sanitized.optBoolean("isApp", false)) {
                return RuntimeDecision.Reject("App chat mode is not allowed in Study Player")
            }
            sanitized.put("isApp", false)
            sanitized.put("studyPlayer", true)
        }

        if (action == "intentionGrant") {
            if (sanitized.optBoolean("isApp", false)) {
                return RuntimeDecision.Reject("App grants are not allowed in Study Player")
            }
            sanitized.put("isApp", false)
        }

        if (action in STUDY_PLAYER_SESSION_ACTIONS) {
            sanitized.put("studyPlayer", true)
        }

        return RuntimeDecision.ForwardToBackground(
            action = action,
            messageJson = sanitized.toString(),
            stripEntitlementFromResponse = action == "getAccess"
        )
    }

    /**
     * Parses a raw JSON envelope received on the `WebMessageListener` port into
     * a validated [BridgeRequest] or [BridgeRequest.Rejected].
     */
    fun parseBridgeRequest(rawJson: String?): BridgeRequest {
        if (rawJson.isNullOrBlank()) return BridgeRequest.Rejected(null, "Empty bridge message")
        val obj = try {
            JSONObject(rawJson)
        } catch (e: Exception) {
            return BridgeRequest.Rejected(null, "Invalid JSON")
        }

        val id = obj.optString("id", "").takeIf { it.isNotEmpty() && it.length <= 64 }
        val op = obj.optString("op", "").trim()
        if (op !in ALLOWED_BRIDGE_OPS) {
            return BridgeRequest.Rejected(id, "Disallowed bridge operation: $op")
        }

        return when (op) {
            "getSharedPayload" -> {
                if (id == null) BridgeRequest.Rejected(null, "Missing request id")
                else BridgeRequest.GetSharedPayload(id)
            }
            "setPlaybackActive" -> {
                val active = obj.optBoolean("active", false)
                if (!active) {
                    BridgeRequest.SetPlaybackActive(active = false, videoId = "", domain = "")
                } else {
                    val videoId = obj.optString("videoId", "").trim()
                    val domain = obj.optString("domain", "").trim()
                    if (!VIDEO_ID_RE.matches(videoId)) {
                        BridgeRequest.Rejected(id, "Invalid video ID")
                    } else if (domain.isNotEmpty() && !isAllowedTargetDomain(domain)) {
                        BridgeRequest.Rejected(id, "Disallowed target domain")
                    } else {
                        BridgeRequest.SetPlaybackActive(active = true, videoId = videoId, domain = domain)
                    }
                }
            }
            "closePlayer" -> BridgeRequest.ClosePlayer
            "openFallbackUrl" -> {
                val safeUrl = validateFallbackUrl(obj.optString("url", ""))
                if (safeUrl == null) {
                    BridgeRequest.Rejected(id, "Fallback URL must be an https YouTube video URL")
                } else {
                    BridgeRequest.OpenFallbackUrl(id, safeUrl)
                }
            }
            "sendMessage" -> {
                val msgObj = obj.optJSONObject("message")
                val decision = classifyRuntimeMessage(msgObj)
                if (decision is RuntimeDecision.Reject) {
                    BridgeRequest.Rejected(id, decision.reason)
                } else {
                    BridgeRequest.SendMessage(id, decision)
                }
            }
            else -> BridgeRequest.Rejected(id, "Disallowed bridge operation: $op")
        }
    }

    /**
     * Decodes a `BackgroundJsHelper` response string and strips sensitive
     * fields (the hosted bearer token inside `getAccess.entitlement`) before
     * handing it back to the Study Player WebView.
     */
    fun sanitizeBackgroundResponse(action: String, responseJson: String?): Any {
        if (responseJson.isNullOrBlank()) return JSONObject.NULL
        val trimmed = responseJson.trim()
        val parsed = try {
            when {
                trimmed.startsWith("{") -> JSONObject(trimmed)
                trimmed.startsWith("[") -> JSONArray(trimmed)
                trimmed == "true" -> true
                trimmed == "false" -> false
                trimmed == "null" -> JSONObject.NULL
                trimmed.startsWith("\"") || trimmed.first().isDigit() || trimmed.first() == '-' -> {
                    val tok = JSONTokener(trimmed)
                    val value = tok.nextValue()
                    if (tok.more()) return JSONObject.NULL
                    value ?: JSONObject.NULL
                }
                else -> return JSONObject.NULL
            }
        } catch (e: Exception) {
            return JSONObject.NULL
        }
        if (action == "getAccess" && parsed is JSONObject) {
            val copy = JSONObject(parsed.toString())
            copy.remove("entitlement")
            return copy
        }
        return parsed
    }
}
