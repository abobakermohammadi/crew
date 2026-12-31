// SECURITY FILE. Do not edit. The computer's certificate is self-signed: the fingerprint from pairing is the only
// thing that says we talk to the right one. Exactly one leaf certificate is accepted.
package com.crew.app.security

import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.Certificate
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

class Pin(fingerprint: String) {
    private val wanted = fingerprint.lowercase()

    fun matches(der: ByteArray): Boolean = hex(MessageDigest.getInstance("SHA-256").digest(der)) == wanted

    private fun mustMatch(leaf: Certificate?) {
        if (leaf == null || !matches(leaf.encoded)) throw CertificateException("certificate is not the paired one")
    }

    private val trust = object : X509TrustManager {
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = mustMatch(chain?.firstOrNull())
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) { throw CertificateException() }
        override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
    }

    private val sockets = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), SecureRandom()) }.socketFactory

    // Addresses are IPs, so the name is not what proves it: the same pinned leaf is checked again.
    private val names = HostnameVerifier { _, session ->
        runCatching { mustMatch(session.peerCertificates.firstOrNull()) }.isSuccess
    }

    fun apply(connection: HttpsURLConnection) {
        connection.sslSocketFactory = sockets
        connection.hostnameVerifier = names
        connection.instanceFollowRedirects = false
    }

    companion object {
        fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
    }
}
