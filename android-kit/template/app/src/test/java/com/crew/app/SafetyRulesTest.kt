// SECURITY FILE. Do not edit or delete.
package com.crew.app

import com.crew.app.net.Addresses
import com.crew.app.net.CrewState
import com.crew.app.net.crewJson
import com.crew.app.security.Pairing
import com.crew.app.security.Pin
import com.crew.app.security.Safety
import java.security.MessageDigest
import java.util.Base64
import kotlinx.serialization.decodeFromString
import org.junit.Assert.*
import org.junit.Test

class SafetyRulesTest {
    private fun link(json: String) = "crew://pair?d=" + Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray())
    private fun pairing(url: String = "https://192.0.2.1:4400", fp: String = "a".repeat(64), token: String = "example") =
        link("""{"v":1,"urls":["$url"],"token":"$token","fp":"$fp","name":"Example"}""")

    @Test fun goodLinkIsRead() = assertEquals("Example", Pairing.fromLink(pairing())?.name)

    @Test fun unsafeLinksAreRefused() {
        assertNull(Pairing.fromLink(pairing(url = "http://192.0.2.1")))
        assertNull(Pairing.fromLink(pairing(fp = "abc")))
        assertNull(Pairing.fromLink(pairing(token = "")))
        assertNull(Pairing.fromLink("https://example.com/?d=e30"))
    }

    @Test fun tokenIsNeverPrinted() = assertFalse(Pairing.fromLink(pairing(token = "secretword")).toString().contains("secretword"))

    @Test fun pinTakesOnlyItsCertificate() {
        val der = "certificate".toByteArray()
        val pin = Pin(Pin.hex(MessageDigest.getInstance("SHA-256").digest(der)).uppercase())
        assertTrue(pin.matches(der))
        assertFalse(pin.matches("another".toByteArray()))
    }

    @Test fun addressesAndResends() {
        val all = listOf("https://a", "http://b", "https://c")
        assertEquals(listOf("https://c", "https://a"), Addresses.order(all, "https://c"))
        assertEquals(listOf("https://a", "https://c"), Addresses.order(all, null))
        assertFalse(Addresses.mayTryNext("POST", connected = true))
        assertTrue(Addresses.mayTryNext("POST", connected = false))
    }

    @Test fun allowOnlyForFullyVisibleText() {
        fun may(detail: String = "npm test", truncated: Boolean = false, questions: Boolean = false, seen: Boolean = true, live: Boolean = true) =
            Safety.mayAllow(detail, truncated, questions, seen, live)
        assertTrue(may())
        assertFalse(may(truncated = true))
        assertFalse(may(seen = false))
        assertFalse(may(live = false))
        assertFalse(may(questions = true))
        assertFalse(may(detail = "ls \u202E fdp.exe"))
        assertFalse(may(detail = "ls\u0007"))
    }

    @Test fun unknownFieldsAndMissingTruncatedStaySafe() {
        val state = crewJson.decodeFromString<CrewState>("""{"rev":"1","new":true,"approvals":[{"id":"p"}]}""")
        assertTrue(state.approvals.first().truncated)
    }
}
