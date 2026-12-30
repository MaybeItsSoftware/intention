package uk.co.maybeitssoftware.intention

import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.UUID

/**
 * The billing id this device can work out again after a reinstall, with
 * backup on or off.
 *
 * ANDROID_ID (Android 8+, our minSdk) belongs to one signing key, user and
 * device: no other developer's app sees this value, and it survives an
 * uninstall. It changes on a factory reset, and between a debug build and a
 * Play build, because their signing keys differ.
 *
 * Only this hash ever leaves the device, never ANDROID_ID itself. Changing the
 * prefix changes every id and strands the credit behind them.
 */
object DeviceRecoveryId {
    private const val PREFIX = "uk.co.maybeitssoftware.intention.billing-recovery.v1:"

    // Returned by many devices at once on some old firmware: not an identity.
    private const val SHARED_BROKEN_ID = "9774d56d682e549c"

    fun from(androidId: String?): String? {
        val id = androidId?.trim()?.lowercase().orEmpty()
        if (id.length < 8 || id == SHARED_BROKEN_ID || id.all { it == '0' }) return null
        val hash = MessageDigest.getInstance("SHA-256").digest((PREFIX + id).toByteArray(Charsets.UTF_8))
        val bytes = ByteBuffer.wrap(hash)
        return UUID(bytes.long, bytes.long).toString()
    }
}
