package uk.co.maybeitssoftware.intention

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class A11yConsentTest {

    @Test
    fun freshInstallNotAgreedIsNotAllowed() {
        assertFalse(A11yConsent.serviceAllowed(acceptedVersion = 0, declined = false, setupComplete = false))
        assertFalse(A11yConsent.screenTextAllowed(acceptedVersion = 0, declined = false, coachReadsScreen = false))
        assertFalse(A11yConsent.screenTextAllowed(acceptedVersion = 0, declined = false, coachReadsScreen = true))
    }

    @Test
    fun grandfatheredUserKeepsBlockingButNotScreenText() {
        assertTrue(A11yConsent.serviceAllowed(acceptedVersion = 0, declined = false, setupComplete = true))
        assertTrue(A11yConsent.serviceAllowed(acceptedVersion = 1, declined = false, setupComplete = true))
        assertFalse(A11yConsent.screenTextAllowed(acceptedVersion = 0, declined = false, coachReadsScreen = true))
        assertFalse(A11yConsent.screenTextAllowed(acceptedVersion = 1, declined = false, coachReadsScreen = true))
    }

    @Test
    fun declinedAllowsNothing() {
        assertFalse(A11yConsent.serviceAllowed(acceptedVersion = A11yConsent.VERSION, declined = true, setupComplete = true))
        assertFalse(A11yConsent.serviceAllowed(acceptedVersion = 0, declined = true, setupComplete = true))
        assertFalse(A11yConsent.screenTextAllowed(acceptedVersion = A11yConsent.VERSION, declined = true, coachReadsScreen = true))
    }

    @Test
    fun agreedWithoutTickAllowsBlockingButNotScreenText() {
        assertTrue(A11yConsent.serviceAllowed(acceptedVersion = A11yConsent.VERSION, declined = false, setupComplete = false))
        assertFalse(A11yConsent.screenTextAllowed(acceptedVersion = A11yConsent.VERSION, declined = false, coachReadsScreen = false))
    }

    @Test
    fun agreedWithTickAllowsBoth() {
        assertTrue(A11yConsent.serviceAllowed(acceptedVersion = A11yConsent.VERSION, declined = false, setupComplete = false))
        assertTrue(A11yConsent.screenTextAllowed(acceptedVersion = A11yConsent.VERSION, declined = false, coachReadsScreen = true))
    }

    @Test
    fun newerAcceptedVersionStillAllows() {
        val newer = A11yConsent.VERSION + 1
        assertTrue(A11yConsent.serviceAllowed(acceptedVersion = newer, declined = false, setupComplete = false))
        assertTrue(A11yConsent.screenTextAllowed(acceptedVersion = newer, declined = false, coachReadsScreen = true))
    }

    @Test
    fun decliningTheSettingsOptInKeepsBlocking() {
        assertFalse(A11yConsent.declineRevokes(alreadyAgreed = true, serviceRunning = true))
    }

    @Test
    fun decliningBeforeAgreeingOrWithTheSwitchOffRevokes() {
        assertTrue(A11yConsent.declineRevokes(alreadyAgreed = false, serviceRunning = true))
        assertTrue(A11yConsent.declineRevokes(alreadyAgreed = false, serviceRunning = false))
        assertTrue(A11yConsent.declineRevokes(alreadyAgreed = true, serviceRunning = false))
    }
}
