package uk.co.maybeitssoftware.intention

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class PassScopeTest {
    private fun account(service: String, handle: String) =
        JSONObject().put("kind", "account").put("service", service).put("handle", handle)

    @Test
    fun anUnscopedPassCoversEverything() {
        assertEquals(true, PassScope.covers(null, "x.com/home"))
    }

    @Test
    fun aHostOnlyAddressBarCannotBeJudged() {
        assertEquals(null, PassScope.covers(account("x", "jack"), "x.com"))
    }

    @Test
    fun anAccountPassCoversItsPagesOnly() {
        val jack = account("x", "jack")
        assertEquals(true, PassScope.covers(jack, "https://x.com/jack/status/20"))
        assertEquals(true, PassScope.covers(jack, "mobile.x.com/Jack".replace("mobile.", "")))
        assertEquals(false, PassScope.covers(jack, "x.com/jackson"))
        assertEquals(false, PassScope.covers(jack, "x.com/home"))
        val satya = account("linkedin", "satyanadella")
        assertEquals(true, PassScope.covers(satya, "linkedin.com/in/satyanadella/"))
        assertEquals(true, PassScope.covers(satya, "www.linkedin.com/posts/satyanadella_ai-activity-1"))
        assertEquals(false, PassScope.covers(satya, "linkedin.com/feed/"))
        assertEquals(true, PassScope.covers(account("youtube", "mkbhd"), "m.youtube.com/@mkbhd/videos"))
    }

    @Test
    fun aPagePassCoversThatVideoOrPost() {
        val video = JSONObject().put("kind", "page").put("key", "yt:video:dQw4w9WgXcQ")
        assertEquals(true, PassScope.covers(video, "m.youtube.com/watch?v=dQw4w9WgXcQ"))
        assertEquals(false, PassScope.covers(video, "m.youtube.com/watch?v=aaaaaaaaaaa"))
        val post = JSONObject().put("kind", "page").put("key", "reddit:post:abc")
        assertEquals(true, PassScope.covers(post, "reddit.com/r/bikewrench/comments/abc/fix"))
        assertEquals(false, PassScope.covers(post, "reddit.com/r/popular"))
    }
}
