// SECURITY FILE. Do not edit. Which address is tried first, and when a send may move to the next one.
package com.crew.app.net

object Addresses {
    /** The one that worked last goes first. Only https. */
    fun order(all: List<String>, lastGood: String?): List<String> {
        val safe = all.filter { it.startsWith("https://") }
        return if (lastGood != null && lastGood in safe) listOf(lastGood) + safe.filter { it != lastGood } else safe
    }

    /** A read may always go on; a send only when it surely never arrived, so nothing is said twice. */
    fun mayTryNext(method: String, connected: Boolean): Boolean = method == "GET" || !connected
}
