package uk.co.maybeitssoftware.intention

import org.json.JSONObject

// Whether a pinned pass (a session's `scope`, written by shared/background.js)
// still covers what a browser's address bar shows. The Kotlin twin of
// sessionCoversUrl in shared/parts.js, for the two kinds the coach pins:
//
//   * account — "only @jack": the handle's profile and the pages under it
//   * page    — one video, one post
//
// Three answers, not two. Android browsers often show only the host in the
// address bar, and then there is no path to judge: null, and the pass is left
// alone, exactly as every pass behaved before this existed. Only an address
// that clearly is somewhere else returns false and brings the coach back.
object PassScope {
    fun covers(scope: JSONObject?, urlText: String): Boolean? {
        if (scope == null) return true
        val (host, segments, query) = parse(urlText) ?: return null
        if (segments.isEmpty() && query.isEmpty()) return null
        return when (scope.optString("kind")) {
            "account" -> coversAccount(scope, host, segments)
            "page" -> coversPage(scope, segments, query)
            else -> null
        }
    }

    private fun coversAccount(scope: JSONObject, host: String, s: List<String>): Boolean {
        val handle = scope.optString("handle").lowercase()
        if (handle.isEmpty()) return false
        val first = s.getOrNull(0).orEmpty()
        return when (scope.optString("service")) {
            "instagram" -> first == handle || (first == "stories" && s.getOrNull(1) == handle)
            "x" -> first == handle
            "tiktok", "youtube" -> first == "@$handle"
            "linkedin" -> (first == "in" && s.getOrNull(1) == handle) ||
                (first == "posts" && s.getOrNull(1)?.substringBefore('_') == handle)
            else -> false
        } && host.isNotEmpty()
    }

    private fun coversPage(scope: JSONObject, s: List<String>, query: Map<String, String>): Boolean {
        val key = scope.optString("key")
        return when {
            key.startsWith("yt:video:") -> {
                val id = key.removePrefix("yt:video:")
                query["v"] == id || (s.getOrNull(0) == "shorts" && s.getOrNull(1) == id.lowercase()) ||
                    s.getOrNull(1) == id.lowercase()
            }
            key.startsWith("reddit:post:") -> {
                val i = s.indexOf("comments")
                i >= 0 && s.getOrNull(i + 1) == key.removePrefix("reddit:post:").lowercase()
            }
            else -> {
                // Same path as the page the pass was granted for.
                val pinned = parse(scope.optString("url")) ?: return false
                pinned.second == s
            }
        }
    }

    // host (no www./m.), lowercased path segments, and the query — with the
    // video id kept in its own case, since YouTube ids are case-sensitive.
    private fun parse(raw: String): Triple<String, List<String>, Map<String, String>>? {
        var text = raw.trim()
        if (text.isEmpty() || text.contains(' ')) return null
        text = text.replace(Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://"), "")
        val hostEnd = text.indexOfAny(charArrayOf('/', '?', '#')).let { if (it < 0) text.length else it }
        val host = text.substring(0, hostEnd).lowercase().removePrefix("www.").removePrefix("m.")
        if (!host.contains('.')) return null
        val rest = text.substring(hostEnd).substringBefore('#')
        val path = rest.substringBefore('?')
        val queryText = if (rest.contains('?')) rest.substringAfter('?') else ""
        val segments = path.split('/').filter { it.isNotEmpty() }.map { it.lowercase() }
        val query = queryText.split('&').mapNotNull {
            val k = it.substringBefore('=')
            if (k.isEmpty()) null else k to it.substringAfter('=', "")
        }.toMap()
        return Triple(host, segments, query)
    }
}
