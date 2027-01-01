package uk.co.maybeitssoftware.intention

import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScheduleEvaluatorTest {
    @Test fun legacySingleWindowDaytimeAndOvernight() {
        val work = JSONObject("""{"days":[1,2,3,4,5],"startMinutes":540,"endMinutes":1020}""")
        assertTrue(ScheduleEvaluator.isScheduleActive(work, 1, 600))   // Mon 10:00
        assertFalse(ScheduleEvaluator.isScheduleActive(work, 1, 1080)) // Mon 18:00
        assertFalse(ScheduleEvaluator.isScheduleActive(work, 6, 600))  // Sat 10:00

        val overnight = JSONObject("""{"days":[1,2,3,4,5],"startMinutes":1320,"endMinutes":420}""")
        assertTrue(ScheduleEvaluator.isScheduleActive(overnight, 1, 1380)) // Mon 23:00
        assertTrue(ScheduleEvaluator.isScheduleActive(overnight, 2, 360))  // Tue 06:00 spillover
        assertFalse(ScheduleEvaluator.isScheduleActive(overnight, 2, 480)) // Tue 08:00
    }

    @Test fun multiWindowDifferentHoursPerWeekday() {
        val multi = JSONObject(
            """
            {
              "windows": [
                {"days":[1,2,3,4,5],"startMinutes":540,"endMinutes":750},
                {"days":[1,2,3,4,5],"startMinutes":840,"endMinutes":1080},
                {"days":[0,6],"startMinutes":600,"endMinutes":840}
              ]
            }
            """.trimIndent()
        )
        // Mon 09:30 (morning block) -> active
        assertTrue(ScheduleEvaluator.isScheduleActive(multi, 1, 570))
        // Mon 13:00 (lunch gap) -> inactive
        assertFalse(ScheduleEvaluator.isScheduleActive(multi, 1, 780))
        // Mon 15:00 (afternoon block) -> active
        assertTrue(ScheduleEvaluator.isScheduleActive(multi, 1, 900))
        // Sat 11:00 (weekend block) -> active
        assertTrue(ScheduleEvaluator.isScheduleActive(multi, 6, 660))
        // Sat 15:00 (after weekend block) -> inactive
        assertFalse(ScheduleEvaluator.isScheduleActive(multi, 6, 900))
    }

    @Test fun malformedOrEmptyScheduleFailsClosed() {
        assertTrue(ScheduleEvaluator.isScheduleActive(null, 1, 600))
        assertTrue(ScheduleEvaluator.isScheduleActive(JSONObject("""{"windows":[]}"""), 1, 600))
        assertTrue(ScheduleEvaluator.isScheduleActive(JSONObject("""{"days":[],"startMinutes":540,"endMinutes":1020}"""), 1, 600))
    }
}
