package uk.co.maybeitssoftware.intention

import android.graphics.Rect
import android.os.Build
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

// What the user is looking at inside a blocked app or a blocked site, read
// from the accessibility tree at the two moments the coach needs it: the gate
// (what they are opening) and the check-in (what they ended up on).
//
// The browser extension has had this for years (shared/page_context.js reads
// the video title, the thread, the channel). On Android the coach was told it
// "cannot see a screen, a post, a video" — true until now. The accessibility
// service already sees the tree to find the address bar; this reads a little
// more of it, at those two moments only, never continuously.
//
// What it will not read, by construction:
//   * editable fields and their children (so typed text in web contenteditable
//     children is skipped too) — whatever the user is typing is theirs, not context;
//   * password nodes and their children;
//   * anything off screen.
// Visible non-editable text on screen can include titles, posts, comments,
// messages, and names. IntentionAccessibilityService checks
// A11yConsent.screenTextAllowed BEFORE reading the tree (and background.js
// checks coachReadsScreen too), so nothing is read unless the user has agreed
// and opted in. The cap below keeps it to a glance, not a transcript.
//
// The selection logic is a pure function of plain candidates (pick), so it is
// tested without a device; the tree walk is the thin part that is not.
object ScreenReader {
    private const val MAX_NODES = 600
    private const val MAX_DEPTH = 40
    private const val MAX_LINES = 12
    private const val MAX_CHARS = 700
    private const val MAX_LINE = 200

    data class Candidate(
        val text: String,
        val top: Int,
        val height: Int,
        val viewId: String,
        val isHeading: Boolean
    )

    data class Snapshot(
        val title: String,
        val url: String,
        val lines: List<String>
    ) {
        fun isEmpty(): Boolean = title.isBlank() && url.isBlank() && lines.isEmpty()

        fun toJson(): String = JSONObject().apply {
            if (title.isNotBlank()) put("title", title)
            if (url.isNotBlank()) put("url", url)
            if (lines.isNotEmpty()) put("lines", JSONArray(lines))
        }.toString()
    }

    // Per-app view ids that name the thing being looked at. Best effort, like
    // the browser address-bar ids in IntentionAccessibilityService: internal
    // ids, which an app update can rename. When none match, pick() falls back
    // to the most prominent visible text, which is usually the title anyway.
    private val TITLE_IDS: Map<String, List<String>> = mapOf(
        "com.google.android.youtube" to listOf("title", "video_title", "reel_main_title", "shorts_video_title"),
        "com.reddit.frontpage" to listOf("post_title", "title"),
        "com.twitter.android" to listOf("tweet_text", "content_text"),
        "com.instagram.android" to listOf("row_feed_comment_textview_layout", "clips_caption_component", "row_feed_photo_profile_name"),
        "com.zhiliaoapp.musically" to listOf("desc", "title"),
        "com.ss.android.ugc.trill" to listOf("desc", "title"),
        "com.facebook.katana" to listOf("title"),
        "com.linkedin.android" to listOf("feed_render_item_text", "title"),
        "tv.twitch.android.app" to listOf("stream_title", "title"),
        "com.netflix.mediaclient" to listOf("title", "video_details_title"),
        "com.pinterest" to listOf("title")
    )

    // Chrome and its relatives put the web page in the tree as a WebView node
    // whose text is the document title.
    private const val WEBVIEW_CLASS = "android.webkit.WebView"

    fun readBrowser(root: AccessibilityNodeInfo?, urlText: String?): Snapshot {
        val url = urlText?.trim().orEmpty()
        if (root == null) return Snapshot("", url, emptyList())
        var title = ""
        val candidates = mutableListOf<Candidate>()
        walk(root) { node, inWeb ->
            if (title.isEmpty() && node.className?.toString() == WEBVIEW_CLASS) {
                title = clean(node.text?.toString() ?: node.contentDescription?.toString())
            }
            if (inWeb) candidateOf(node)?.let { candidates.add(it) }
        }
        val picked = pick(candidates, emptySet())
        return Snapshot(title.ifBlank { picked.title }, url, picked.lines)
    }

    fun readApp(root: AccessibilityNodeInfo?, packageName: String): Snapshot {
        if (root == null) return Snapshot("", "", emptyList())
        val ids = TITLE_IDS[packageName].orEmpty().map { "$packageName:id/$it" }.toSet()
        val candidates = mutableListOf<Candidate>()
        walk(root) { node, _ -> candidateOf(node)?.let { candidates.add(it) } }
        val picked = pick(candidates, ids)
        return Snapshot(picked.title, "", picked.lines)
    }

    data class Picked(val title: String, val lines: List<String>)

    // Ordered top to bottom, de-duplicated, chrome-like labels dropped. The
    // title is a known title id when one matched, else the first heading,
    // else the first line long enough to be a title rather than a button.
    fun pick(candidates: List<Candidate>, titleIds: Set<String>): Picked {
        val seen = HashSet<String>()
        val ordered = candidates
            .filter { isContent(it.text) }
            .sortedWith(compareBy({ it.top }, { -it.height }))
            .filter { seen.add(it.text.lowercase()) }
        val title = ordered.firstOrNull { it.viewId in titleIds }?.text
            ?: ordered.firstOrNull { it.isHeading && it.text.length >= 8 }?.text
            ?: ordered.firstOrNull { it.text.length >= 20 }?.text
            ?: ""
        val lines = mutableListOf<String>()
        var total = 0
        for (c in ordered) {
            if (c.text == title) continue
            if (lines.size >= MAX_LINES || total + c.text.length > MAX_CHARS) break
            lines.add(c.text)
            total += c.text.length
        }
        return Picked(title, lines)
    }

    // Short labels ("Like", "Share", "12K", "Home") are the app's chrome, not
    // what is being looked at.
    fun isContent(text: String): Boolean {
        if (text.length < 4) return false
        if (text.none { it.isLetter() }) return false
        val words = text.split(' ').filter { it.isNotBlank() }
        if (words.size == 1 && text.length < 12) return false
        return true
    }

    fun clean(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val flat = raw
            .replace(Regex("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
        return if (flat.length <= MAX_LINE) flat else flat.take(MAX_LINE).trim() + "…"
    }

    private fun candidateOf(node: AccessibilityNodeInfo): Candidate? {
        if (node.isEditable || node.isPassword || !node.isVisibleToUser) return null
        val text = clean(node.text?.toString() ?: node.contentDescription?.toString())
        if (text.isEmpty()) return null
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (bounds.isEmpty) return null
        return Candidate(
            text = text,
            top = bounds.top,
            height = bounds.height(),
            viewId = node.viewIdResourceName.orEmpty(),
            isHeading = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && node.isHeading
        )
    }

    // Depth-first, bounded both ways: a feed can hold thousands of nodes and
    // this runs on the service's main thread.
    private fun walk(root: AccessibilityNodeInfo, visit: (AccessibilityNodeInfo, Boolean) -> Unit) {
        var count = 0
        fun go(node: AccessibilityNodeInfo, depth: Int, inWeb: Boolean) {
            if (count >= MAX_NODES || depth > MAX_DEPTH) return
            // Do not read or descend into editable or password nodes (typed
            // text inside web contenteditable children must not be read).
            if (node.isEditable || node.isPassword) return
            count++
            val web = inWeb || node.className?.toString() == WEBVIEW_CLASS
            visit(node, web)
            for (i in 0 until node.childCount) {
                val child = try { node.getChild(i) } catch (e: Exception) { null } ?: continue
                go(child, depth + 1, web)
            }
        }
        go(root, 0, false)
    }
}
