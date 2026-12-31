// SECURITY FILE. Do not edit. Same rules as apple/Shared Pairing: https only, a 64 character fingerprint, a token.
package com.crew.app.security

import java.net.URI
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json

@Serializable
data class Pairing(val v: Int, val urls: List<String>, val token: String, val fp: String, val name: String) {
    /** Never print the token. */
    override fun toString() = "Pairing($name)"

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** A crew://pair?d=... link, or null when it is not a safe pairing. */
        fun fromLink(link: String): Pairing? = runCatching {
            val uri = URI(link.trim())
            require(uri.scheme == "crew" && uri.host == "pair")
            val d = uri.rawQuery.split("&").first { it.startsWith("d=") }.removePrefix("d=")
            val text = String(Base64.getUrlDecoder().decode(d.trimEnd('=')), Charsets.UTF_8)
            json.decodeFromString<Pairing>(text).takeIf { it.safe }
        }.getOrNull()
    }

    val safe: Boolean
        get() = v == 1 && urls.isNotEmpty() && urls.all { it.startsWith("https://") } &&
            fp.length == 64 && fp.all { it.lowercaseChar() in "0123456789abcdef" } && token.isNotEmpty()
}
