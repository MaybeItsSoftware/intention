package uk.co.maybeitssoftware.intention

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceRecoveryIdTest {
    // Pinned: a different answer here strands every balance keyed by the old one.
    @Test
    fun sameDeviceAlwaysGivesTheSameId() {
        assertEquals("82f10415-d7d8-b2a7-0d1d-acb7bd8cc5d1", DeviceRecoveryId.from("0123456789abcdef"))
        assertEquals(DeviceRecoveryId.from("0123456789abcdef"), DeviceRecoveryId.from(" 0123456789ABCDEF "))
    }

    @Test
    fun differentDevicesDiffer() {
        assertNotEquals(DeviceRecoveryId.from("0123456789abcdef"), DeviceRecoveryId.from("0123456789abcdee"))
    }

    @Test
    fun fitsWhatTheBackendAndPlayAccept() {
        val id = DeviceRecoveryId.from("0123456789abcdef")!!
        assertTrue(Regex("^[A-Za-z0-9-]{8,64}$").matches(id))
        assertTrue(!id.contains("0123456789abcdef"))
    }

    @Test
    fun refusesValuesThatAreNotOneDevice() {
        for (bad in listOf(null, "", "abc", "0000000000000000", "9774d56d682e549c")) {
            assertNull(DeviceRecoveryId.from(bad))
        }
    }
}
