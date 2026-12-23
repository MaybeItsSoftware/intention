package uk.co.maybeitssoftware.intention

import org.json.JSONObject

/**
 * Pure evaluator for per-target blocking schedules (P1.7).
 *
 * Accepts both the legacy single-window format:
 *   { "days": [1,2,3,4,5], "startMinutes": 540, "endMinutes": 1020 }
 * and the multi-window format:
 *   { "windows": [ { "days": [1,2,3,4,5], "startMinutes": 540, "endMinutes": 750 }, ... ] }
 *
 * Fails closed (`true`, meaning blocking is active) on absent, disabled, or
 * unreadable schedules so a malformed rule never silently unblocks a target.
 */
object ScheduleEvaluator {
    fun isScheduleActive(schedule: JSONObject?, dayOfWeekJs: Int, minutesOfDay: Int): Boolean {
        if (schedule == null) return true
        if (!schedule.optBoolean("enabled", true)) return true
        if (dayOfWeekJs !in 0..6 || minutesOfDay !in 0..1439) return true

        val windowsArr = schedule.optJSONArray("windows")
        if (windowsArr != null) {
            var validWindows = 0
            for (i in 0 until windowsArr.length()) {
                val win = windowsArr.optJSONObject(i) ?: continue
                if (!isValidWindow(win)) continue
                validWindows += 1
                if (isWindowActive(win, dayOfWeekJs, minutesOfDay)) return true
            }
            // No valid windows -> fail closed (always on).
            return validWindows == 0
        }

        if (!isValidWindow(schedule)) return true
        return isWindowActive(schedule, dayOfWeekJs, minutesOfDay)
    }

    private fun isValidWindow(win: JSONObject): Boolean {
        val start = win.optInt("startMinutes", -1)
        val end = win.optInt("endMinutes", -1)
        val daysArr = win.optJSONArray("days") ?: return false
        if (start < 0 || start > 1439 || end < 0 || end > 1440 || start == end) return false
        for (i in 0 until daysArr.length()) {
            val d = daysArr.optInt(i, -1)
            if (d in 0..6) return true
        }
        return false
    }

    internal fun isWindowActive(win: JSONObject, dayOfWeekJs: Int, minutesOfDay: Int): Boolean {
        val start = win.optInt("startMinutes", -1)
        val end = win.optInt("endMinutes", -1)
        val daysArr = win.optJSONArray("days") ?: return false
        val days = HashSet<Int>(daysArr.length())
        for (i in 0 until daysArr.length()) {
            val d = daysArr.optInt(i, -1)
            if (d in 0..6) days.add(d)
        }
        if (days.isEmpty()) return false
        return if (start < end) {
            days.contains(dayOfWeekJs) && minutesOfDay in start until end
        } else {
            val prevDow = (dayOfWeekJs + 6) % 7
            (days.contains(dayOfWeekJs) && minutesOfDay >= start) ||
                (days.contains(prevDow) && minutesOfDay < end)
        }
    }
}
