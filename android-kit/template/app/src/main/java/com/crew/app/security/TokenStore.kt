// SECURITY FILE. Do not edit. The pairing holds the token: it is stored only encrypted with a key that never
// leaves the Android Keystore. Never log it.
package com.crew.app.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json

class TokenStore(context: Context) {
    private val prefs = context.getSharedPreferences("crew.pairing", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }

    fun save(pairing: Pairing) {
        val cipher = Cipher.getInstance(MODE).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val data = cipher.doFinal(Json.encodeToString(pairing).toByteArray())
        prefs.edit().putString("iv", encode(cipher.iv)).putString("data", encode(data)).apply()
    }

    fun load(): Pairing? = runCatching {
        val iv = decode(prefs.getString("iv", null)!!)
        val cipher = Cipher.getInstance(MODE).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv)) }
        Json.decodeFromString<Pairing>(String(cipher.doFinal(decode(prefs.getString("data", null)!!)))).takeIf { it.safe }
    }.getOrNull()

    fun clear() = prefs.edit().clear().apply()

    private fun encode(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)
    private fun decode(s: String) = Base64.decode(s, Base64.NO_WRAP)

    private companion object {
        const val ALIAS = "crew.pairing"
        const val MODE = "AES/GCM/NoPadding"
    }
}
