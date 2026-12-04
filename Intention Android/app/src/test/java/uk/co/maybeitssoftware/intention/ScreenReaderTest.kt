package uk.co.maybeitssoftware.intention

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenReaderTest {
    private fun c(text: String, top: Int, id: String = "", heading: Boolean = false, height: Int = 40) =
        ScreenReader.Candidate(text, top, height, id, heading)

    @Test
    fun aKnownTitleIdWinsOverWhateverIsAboveIt() {
        val picked = ScreenReader.pick(
            listOf(
                c("Subscribe to more channels like this", 10),
                c("How to fix a bike chain in five minutes", 200, "com.google.android.youtube:id/title"),
                c("Park Tool channel description goes here", 300)
            ),
            setOf("com.google.android.youtube:id/title")
        )
        assertEquals("How to fix a bike chain in five minutes", picked.title)
        assertFalse(picked.lines.contains(picked.title))
    }

    @Test
    fun withoutAnIdTheFirstHeadingThenTheFirstLongLineIsTheTitle() {
        assertEquals("Thread about sourdough",
            ScreenReader.pick(listOf(c("Short label here", 5), c("Thread about sourdough", 50, heading = true)), emptySet()).title)
        assertEquals("A sentence long enough to be a title",
            ScreenReader.pick(listOf(c("Home feed", 5), c("A sentence long enough to be a title", 50)), emptySet()).title)
    }

    @Test
    fun appChromeIsNotContent() {
        assertFalse(ScreenReader.isContent("Like"))
        assertFalse(ScreenReader.isContent("12.4K"))
        assertFalse(ScreenReader.isContent("Subscribe"))
        assertTrue(ScreenReader.isContent("Watch later list"))
    }

    @Test
    fun duplicatesGoAndTheOutputIsCapped() {
        val many = (0 until 50).map { c("Line number $it of a long feed", it * 10) } +
            c("line number 1 of a long feed", 999)
        val picked = ScreenReader.pick(many, emptySet())
        assertTrue(picked.lines.size <= 12)
        assertEquals(1, picked.lines.count { it.lowercase() == "line number 1 of a long feed" })
    }

    @Test
    fun cleaningFlattensControlAndBidiCharactersAndCaps() {
        assertEquals("a b c", ScreenReader.clean("a\nb‮c"))
        assertTrue(ScreenReader.clean("x".repeat(500)).length <= 201)
    }
}
