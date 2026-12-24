package uk.co.maybeitssoftware.intention

import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder

/**
 * Pure URL parsing, embed pinning, asset path resolution, and session
 * classification for Android's "Watch with Intention" share target
 * ([StudyPlayerActivity]).
 *
 * Kept free of Android framework calls so every parsing and security rule
 * runs directly in local JVM unit tests.
 */
object StudyPlayerLink {

    data class ParsedYouTubeLink(
        val videoId: String,
        val canonicalUrl: String,
        val playlistId: String? = null,
        val startSeconds: Int = 0,
        val isShort: Boolean = false
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("videoId", videoId)
            put("canonicalUrl", canonicalUrl)
            if (playlistId != null) put("playlistId", playlistId)
            put("startSeconds", startSeconds)
            put("isShort", isShort)
        }
    }

    private val VIDEO_ID_RE = Regex("^[A-Za-z0-9_-]{3,32}$")
    private val PLAYLIST_ID_RE = Regex("^[A-Za-z0-9_-]{6,64}$")
    private val AUTO_MIX_PLAYLIST_RE = Regex("^(?:RD|WL|LL)", RegexOption.IGNORE_CASE)
    private val URL_CANDIDATE_RE = Regex(
        """(?:https?://|(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)/)\S+""",
        RegexOption.IGNORE_CASE
    )
    private val TRAILING_PUNCTUATION = setOf('.', ',', ';', ':', '!', '?', ')', ']', '>', '\'', '"')
    private val ALLOWED_ASSET_EXTENSIONS = setOf("html", "js", "css", "woff2", "png", "svg")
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

    /**
     * Extracts the first concrete YouTube video link from Android's ACTION_SEND
     * EXTRA_TEXT (falling back to EXTRA_SUBJECT). Returns null for homepages,
     * channel pages, search pages, playlist-only links, or non-YouTube URLs.
     */
    fun extractFromSharedText(sharedText: String?, subject: String? = null): ParsedYouTubeLink? {
        for (source in listOf(sharedText, subject)) {
            if (source.isNullOrBlank()) continue
            for (match in URL_CANDIDATE_RE.findAll(source)) {
                val parsed = parseYouTubeVideoUrl(cleanUrlToken(match.value))
                if (parsed != null) return parsed
            }
        }
        return null
    }

    /**
     * Parses a single YouTube video URL into its canonical form.
     * Supports watch?v=, youtu.be/<id>, /live/<id>, /embed/<id>, and /shorts/<id>.
     */
    fun parseYouTubeVideoUrl(rawUrl: String?): ParsedYouTubeLink? {
        val cleaned = cleanUrlToken(rawUrl ?: return null)
        if (cleaned.isEmpty()) return null
        val withScheme = if (cleaned.startsWith("http://", ignoreCase = true) ||
            cleaned.startsWith("https://", ignoreCase = true)
        ) {
            cleaned
        } else {
            "https://$cleaned"
        }

        val uri = try {
            URI(withScheme)
        } catch (e: Exception) {
            return null
        }

        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host?.lowercase()?.trimEnd('.') ?: return null
        if (host !in YOUTUBE_HOSTS) return null

        val segments = (uri.rawPath ?: "").split('/').filter { it.isNotEmpty() }
        val query = parseQueryParams(uri.rawQuery)

        var videoId = ""
        var isShort = false
        when {
            host == "youtu.be" || host == "www.youtu.be" -> {
                if (segments.size == 1) videoId = decodeSegment(segments[0])
            }
            segments.size == 1 && segments[0].equals("watch", ignoreCase = true) -> {
                videoId = query["v"].orEmpty()
            }
            segments.size >= 2 && segments[0].equals("shorts", ignoreCase = true) -> {
                videoId = decodeSegment(segments[1])
                isShort = true
            }
            segments.size >= 2 && (segments[0].equals("live", ignoreCase = true) ||
                segments[0].equals("embed", ignoreCase = true)) -> {
                videoId = decodeSegment(segments[1])
            }
        }

        if (!VIDEO_ID_RE.matches(videoId)) return null

        val rawList = query["list"].orEmpty()
        val playlistId = if (!isShort && PLAYLIST_ID_RE.matches(rawList) && !AUTO_MIX_PLAYLIST_RE.containsMatchIn(rawList)) {
            rawList
        } else {
            null
        }

        val startSeconds = parseTimestamp(query["t"] ?: query["start"])
        val canonicalUrl = if (isShort) {
            "https://www.youtube.com/shorts/$videoId"
        } else {
            buildString {
                append("https://www.youtube.com/watch?v=").append(videoId)
                if (playlistId != null) append("&list=").append(playlistId)
            }
        }

        return ParsedYouTubeLink(
            videoId = videoId,
            canonicalUrl = canonicalUrl,
            playlistId = playlistId,
            startSeconds = startSeconds,
            isShort = isShort
        )
    }

    /**
     * Parses YouTube t=/start= timestamp values such as "90", "90s", "2m15s",
     * or "1h2m3s". Returns 0 for absent or unreadable values.
     */
    fun parseTimestamp(raw: String?): Int {
        val text = raw?.trim()?.lowercase() ?: return 0
        if (text.isEmpty()) return 0
        val plain = text.toIntOrNull()
        if (plain != null) return plain.coerceIn(0, 86_400)
        val match = Regex("^(?:(\\d+)h)?(?:(\\d+)m)?(?:(\\d+)s)?$").matchEntire(text) ?: return 0
        val h = match.groupValues[1].toIntOrNull() ?: 0
        val m = match.groupValues[2].toIntOrNull() ?: 0
        val s = match.groupValues[3].toIntOrNull() ?: 0
        if (h == 0 && m == 0 && s == 0) return 0
        return (h * 3600 + m * 60 + s).coerceIn(0, 86_400)
    }

    /**
     * Builds the privacy-enhanced distraction-free embed URL for [videoId].
     */
    fun buildEmbedUrl(videoId: String, origin: String, startSeconds: Int = 0): String? {
        if (!VIDEO_ID_RE.matches(videoId)) return null
        val params = mutableListOf(
            "enablejsapi=1",
            "rel=0",
            "modestbranding=1",
            "playsinline=1",
            "iv_load_policy=3",
            "fs=1",
            "autoplay=1"
        )
        if (origin.startsWith("https://", ignoreCase = true) && !origin.contains(' ')) {
            params.add("origin=${URLEncoder.encode(origin, "UTF-8")}")
        }
        val clampedStart = startSeconds.coerceIn(0, 86_400)
        if (clampedStart > 0) params.add("start=$clampedStart")
        return "https://www.youtube-nocookie.com/embed/$videoId?${params.joinToString("&")}"
    }

    /**
     * Strict WebView navigation policy for [StudyPlayerActivity]:
     * - Main frame may only stay on the local study-player path.
     * - Subframes may only load `about:blank` or the exact current video's
     *   `youtube-nocookie.com/embed/<currentVideoId>` URL.
     * Any tap on the YouTube logo, a channel link, Shorts, home feed, or
     * external site returns false so the WebView blocks the escape.
     */
    fun isAllowedEmbedNavigation(
        url: String?,
        isMainFrame: Boolean,
        currentVideoId: String?,
        playerOrigin: String,
        playerPathPrefix: String = "/intention-study-player/"
    ): Boolean {
        val raw = url?.trim().orEmpty()
        if (raw.isEmpty()) return false
        val uri = try {
            URI(raw)
        } catch (e: Exception) {
            return false
        }

        if (isMainFrame) {
            val expected = try { URI(playerOrigin) } catch (e: Exception) { return false }
            val schemeMatches = uri.scheme?.equals(expected.scheme, ignoreCase = true) == true
            val hostMatches = uri.host?.equals(expected.host, ignoreCase = true) == true
            val pathMatches = (uri.rawPath ?: "").startsWith(playerPathPrefix)
            return schemeMatches && hostMatches && pathMatches
        }

        if (raw.equals("about:blank", ignoreCase = true)) return true
        val videoId = currentVideoId?.trim().orEmpty()
        if (!VIDEO_ID_RE.matches(videoId)) return false
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        val host = uri.host?.lowercase()?.trimEnd('.') ?: return false
        if (host != "www.youtube-nocookie.com" && host != "youtube-nocookie.com") return false
        val segments = (uri.rawPath ?: "").split('/').filter { it.isNotEmpty() }
        return segments.size == 2 && segments[0] == "embed" && segments[1] == videoId
    }

    /**
     * Maps a request on our local HTTPS player origin to a safe relative path
     * inside `assets/`, or null if the URL belongs to the network or attempts
     * path traversal / disallowed extensions.
     */
    fun assetPathForLocalUrl(
        url: String?,
        playerHost: String,
        playerPathPrefix: String = "/intention-study-player/"
    ): String? {
        val raw = url?.trim().orEmpty()
        if (raw.isEmpty()) return null
        val uri = try {
            URI(raw)
        } catch (e: Exception) {
            return null
        }
        if (!uri.scheme.equals("https", ignoreCase = true)) return null
        if (!uri.host.equals(playerHost, ignoreCase = true)) return null
        val path = uri.rawPath ?: return null
        if (!path.startsWith(playerPathPrefix)) return null
        val relative = path.removePrefix(playerPathPrefix).trimStart('/')
        if (relative.isEmpty() || relative.contains("..") || relative.contains('\\') || relative.contains('\u0000') ||
            relative.contains('%')
        ) {
            return null
        }
        val ext = relative.substringAfterLast('.', "").lowercase()
        if (ext !in ALLOWED_ASSET_EXTENSIONS) return null
        return relative
    }

    /**
     * True for sessions that belong exclusively to Intention's in-app Study
     * Player. Those passes must not be paused by [ForegroundPass] while the
     * player Activity is on screen, must not float a [SessionOverlay], and
     * must NEVER unlock the native YouTube app or external browsers unless
     * explicitly promoted via embed-disabled fallback.
     */
    /**
     * True for any https request to the player's host. Every such request
     * that [assetPathForLocalUrl] doesn't serve from the APK must be answered
     * locally with a 404, never fetched from the live site: the bridge trusts
     * this origin, so live content there must never load in the player.
     */
    fun isPlayerHost(url: String?, playerHost: String): Boolean {
        val uri = try {
            URI(url?.trim().orEmpty())
        } catch (e: Exception) {
            return false
        }
        return uri.scheme.equals("https", ignoreCase = true) && uri.host.equals(playerHost, ignoreCase = true)
    }

    fun isInAppPlayerSession(sessionKey: String?, session: JSONObject?): Boolean {
        if (sessionKey != null && sessionKey.startsWith("study_player:")) return true
        return session?.optString("surface") == "study_player"
    }

    private fun cleanUrlToken(raw: String): String {
        var s = raw.trim()
        while (s.isNotEmpty() && s.last() in TRAILING_PUNCTUATION) {
            s = s.dropLast(1)
        }
        return s
    }

    private fun decodeSegment(raw: String): String = try {
        URLDecoder.decode(raw, "UTF-8")
    } catch (e: Exception) {
        raw
    }

    private fun parseQueryParams(rawQuery: String?): Map<String, String> {
        if (rawQuery.isNullOrEmpty()) return emptyMap()
        val out = LinkedHashMap<String, String>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            val key = decodeSegment(if (idx >= 0) pair.substring(0, idx) else pair)
            val value = if (idx >= 0) decodeSegment(pair.substring(idx + 1)) else ""
            if (key.isNotEmpty() && key !in out) out[key] = value
        }
        return out
    }
}
