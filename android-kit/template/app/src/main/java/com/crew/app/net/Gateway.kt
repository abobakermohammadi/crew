// SECURITY FILE. Do not edit. Talks to the paired computer (apple/Shared/GatewayClient.swift). Add a new route
// in Routes.kt, never here.
package com.crew.app.net

import com.crew.app.BuildConfig
import com.crew.app.security.Pairing
import com.crew.app.security.Pin
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URL
import java.net.URLEncoder
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json

class CrewException(message: String, val code: String? = null) : Exception(message)

val crewJson = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

class Gateway(private val pairing: Pairing) {
    private val pin = Pin(pairing.fp)
    @Volatile private var good: String? = null

    /** Raw answer text. `body` is JSON. */
    suspend fun call(method: String, path: String, query: Map<String, String> = emptyMap(), body: String? = null, timeout: Int = 15_000): String =
        String(bytes(method, path, query, body?.toByteArray(), "application/json", timeout), Charsets.UTF_8)

    /** The same for pictures, files and recordings. */
    suspend fun bytes(method: String, path: String, query: Map<String, String> = emptyMap(), body: ByteArray? = null,
                      type: String = "application/json", timeout: Int = 15_000): ByteArray =
        withContext(Dispatchers.IO) {
            // Find a working address before sending something that must not be sent twice.
            if (method != "GET" && good == null) exchange("GET", "v1/state", emptyMap(), null, type, 6_000)
            exchange(method, path, query, body, type, timeout)
        }

    private fun exchange(method: String, path: String, query: Map<String, String>, body: ByteArray?, type: String, timeout: Int): ByteArray {
        var last = CrewException("The pairing has no usable address. Pair again.")
        val tail = if (query.isEmpty()) "" else "?" + query.entries.joinToString("&") { "${it.key}=${URLEncoder.encode(it.value, "UTF-8").replace("+", "%20")}" }
        for (base in Addresses.order(pairing.urls, good)) {
            var connected = false
            try {
                val c = URL(base.trimEnd('/') + "/" + path + tail).openConnection() as HttpsURLConnection
                try {
                    pin.apply(c)
                    c.requestMethod = method
                    c.connectTimeout = 6_000
                    c.readTimeout = timeout
                    c.useCaches = false
                    c.setRequestProperty("X-Crew-Token", pairing.token)
                    c.setRequestProperty("x-crew-device", "android/${BuildConfig.VERSION_CODE}")
                    if (body != null) {
                        c.doOutput = true
                        c.setFixedLengthStreamingMode(body.size) // no silent resend
                        c.setRequestProperty("Content-Type", type)
                    }
                    c.connect()
                    connected = true
                    if (body != null) c.outputStream.use { it.write(body) }
                    val code = c.responseCode
                    val data = (if (code in 200..299) c.inputStream else c.errorStream)?.use { read(it) } ?: ByteArray(0)
                    good = base
                    if (code !in 200..299) {
                        val failure = runCatching { crewJson.decodeFromString<Failure>(String(data, Charsets.UTF_8)) }.getOrNull()
                        throw CrewException(failure?.error ?: "Your computer answered with error $code.", failure?.code)
                    }
                    return data
                } finally {
                    c.disconnect()
                }
            } catch (e: IOException) {
                if (good == base) good = null
                val wrong = generateSequence<Throwable>(e) { it.cause }.any { it is java.security.cert.CertificateException }
                last = CrewException(if (wrong) "That computer's certificate doesn't match. Pair again." else "Can't reach your computer.",
                    if (wrong) "certificate" else "unreachable")
                if (!Addresses.mayTryNext(method, connected)) break
            }
        }
        throw last
    }

    // A file bigger than this is never held in memory.
    private fun read(from: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val piece = ByteArray(65_536)
        while (true) {
            val n = from.read(piece)
            if (n < 0) return out.toByteArray()
            if (out.size() + n > MAX) throw CrewException("That file is too big for the phone.")
            out.write(piece, 0, n)
        }
    }

    private companion object {
        const val MAX = 30 * 1024 * 1024
    }
}
