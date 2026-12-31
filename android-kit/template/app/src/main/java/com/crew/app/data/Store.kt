// The one place pages read from. The long poll lives here; a page never starts its own.
package com.crew.app.data

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.crew.app.net.*
import com.crew.app.notify.Counts
import com.crew.app.notify.Watcher
import com.crew.app.security.Pairing
import com.crew.app.security.TokenStore
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

class Store(context: Context) {
    private val app = context.applicationContext
    private val tokens = TokenStore(context.applicationContext)
    private var gateway: Gateway? = tokens.load()?.let(::Gateway)

    var paired by mutableStateOf(gateway != null); private set
    var demo by mutableStateOf(false); private set
    var state by mutableStateOf(CrewState()); private set
    /** True only when the computer answered just now. Allow needs it. */
    var live by mutableStateOf(false); private set
    var loaded by mutableStateOf(false); private set
    var problem by mutableStateOf<String?>(null); private set

    fun pair(pairing: Pairing) {
        tokens.save(pairing)
        gateway = Gateway(pairing)
        demo = false; paired = true; loaded = false; state = CrewState()
    }

    fun unpair() {
        tokens.clear()
        Watcher.stop(app)
        Counts.clear(app)
        gateway = null
        demo = false; paired = false; live = false; loaded = false; state = CrewState()
    }

    fun startDemo() {
        demo = true; paired = true; state = Demo.state; live = true; loaded = true; problem = null
    }

    /** Runs while the app is on screen. */
    suspend fun follow() {
        while (true) {
            if (demo) { delay(60_000); continue }
            val g = gateway ?: return
            try {
                state = g.state(if (loaded) state.rev else null, if (loaded) 25 else 0)
                live = true; loaded = true; problem = null
                Counts.save(app, state)
                delay(300)
            } catch (e: CancellationException) {
                live = false
                throw e
            } catch (e: Exception) {
                live = false
                problem = e.message
                delay(3_000)
            }
        }
    }

    /** Null when it worked, else what went wrong in plain words. */
    private suspend fun attempt(work: suspend (Gateway) -> Unit): String? {
        if (demo) return null
        val g = gateway ?: return "Not paired."
        return try {
            work(g); null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            e.message
        }
    }

    /** Any change: `store.act { it.queueChange(…) }`. Null when it worked, else the words to show. */
    suspend fun act(work: suspend (Gateway) -> Unit): String? = attempt(work)

    suspend fun send(agent: String, text: String, requestId: UUID) = attempt { it.send(agent, text, requestId) }
    suspend fun answer(approval: String, allow: Boolean) = attempt { it.answer(approval, allow) }.also {
        if (demo) state = state.copy(approvals = state.approvals.filter { a -> a.id != approval })
    }
    suspend fun stop(agent: String) = attempt { it.stop(agent) }

    /** For a page's own reads: `store.read(Demo.limits) { it.limits() }`. Throws with plain words. */
    suspend fun <T> read(example: T, work: suspend (Gateway) -> T): T =
        if (demo) example else work(gateway ?: throw CrewException("Not paired."))
}
