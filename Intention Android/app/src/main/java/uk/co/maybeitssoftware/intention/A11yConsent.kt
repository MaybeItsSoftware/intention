package uk.co.maybeitssoftware.intention

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

// Consent state for Android's AccessibilityService API, stored in its own
// SharedPreferences file so it is independent of the WebView-owned
// intention_prefs and cheap to check on every accessibility event.
//
// VERSION tracks the disclosure revision the user agreed to. Existing users
// who finished setup under the earlier disclosure are grandfathered for
// blocking (setupComplete == true, declined == false) so an update never
// silently switches their blocking off, while optional on-screen text reading
// always requires agreeing to VERSION and having coachReadsScreen enabled.
object A11yConsent {
    const val VERSION = 2

    private const val PREFS = "a11y_consent"
    private const val KEY_ACCEPTED_VERSION = "accepted_version"
    private const val KEY_DECLINED = "declined"

    fun serviceAllowed(acceptedVersion: Int, declined: Boolean, setupComplete: Boolean): Boolean =
        !declined && (acceptedVersion >= VERSION || setupComplete)

    fun screenTextAllowed(acceptedVersion: Int, declined: Boolean, coachReadsScreen: Boolean): Boolean =
        !declined && acceptedVersion >= VERSION && coachReadsScreen

    // "No thanks" withdraws consent, except on the one visit that only asks
    // about on-screen text: an already-agreed user with the service running,
    // turning that option on from Settings. Saying no there must not switch
    // blocking off.
    fun declineRevokes(alreadyAgreed: Boolean, serviceRunning: Boolean): Boolean =
        !(alreadyAgreed && serviceRunning)

    fun serviceAllowed(context: Context): Boolean {
        val p = prefs(context)
        val declined = p.getBoolean(KEY_DECLINED, false)
        if (declined) return false
        val acceptedVersion = p.getInt(KEY_ACCEPTED_VERSION, 0)
        if (acceptedVersion >= VERSION) return true
        return serviceAllowed(acceptedVersion, false, readSharedBoolean(context, "setupComplete"))
    }

    fun screenTextAllowed(context: Context): Boolean {
        val p = prefs(context)
        val declined = p.getBoolean(KEY_DECLINED, false)
        val acceptedVersion = p.getInt(KEY_ACCEPTED_VERSION, 0)
        if (declined || acceptedVersion < VERSION) return false
        return screenTextAllowed(acceptedVersion, false, readSharedBoolean(context, "coachReadsScreen"))
    }

    fun needsDisclosure(context: Context): Boolean =
        prefs(context).getInt(KEY_ACCEPTED_VERSION, 0) < VERSION

    fun declined(context: Context): Boolean =
        prefs(context).getBoolean(KEY_DECLINED, false)

    fun recordAgreed(context: Context, screenText: Boolean) {
        prefs(context).edit()
            .putInt(KEY_ACCEPTED_VERSION, VERSION)
            .putBoolean(KEY_DECLINED, false)
            .apply()
        writeCoachReadsScreen(context, screenText)
    }

    fun recordDeclined(context: Context) {
        prefs(context).edit()
            .putBoolean(KEY_DECLINED, true)
            .putInt(KEY_ACCEPTED_VERSION, 0)
            .apply()
        writeCoachReadsScreen(context, false)
    }

    private fun prefs(context: Context) =
        (context.applicationContext ?: context).getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun readSharedBoolean(context: Context, key: String): Boolean = try {
        val raw = BackgroundJsHelper.getSharedStorage(context, JSONArray().put(key).toString())
        JSONObject(raw).optBoolean(key, false)
    } catch (_: Exception) {
        false
    }

    private fun writeCoachReadsScreen(context: Context, enabled: Boolean) {
        BackgroundJsHelper.setSharedStorage(
            context,
            JSONObject().put("coachReadsScreen", enabled).toString()
        )
    }
}
