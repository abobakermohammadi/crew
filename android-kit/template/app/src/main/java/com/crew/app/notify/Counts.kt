// SECURITY FILE. Do not edit. What may leave the app for the lock screen, the shade and the widget: numbers only.
package com.crew.app.notify

import android.content.Context
import com.crew.app.net.CrewState

object Counts {
    data class Numbers(val working: Int, val waiting: Int, val at: Long)

    fun of(state: CrewState): Pair<Int, Int> {
        val chats = state.leads.filter { !it.isChief }
        val working = chats.count { it.state == "working" || (it.team?.working ?: 0) > 0 }
        val waiting = maxOf(state.approvals.size + (state.hands?.size ?: 0), chats.count { it.state == "waiting" })
        return working to waiting
    }

    private fun prefs(context: Context) = context.getSharedPreferences("crew.counts", Context.MODE_PRIVATE)

    fun save(context: Context, state: CrewState) {
        val (working, waiting) = of(state)
        val old = read(context)
        val now = System.currentTimeMillis()
        if (old != null && old.working == working && old.waiting == waiting && now - old.at < 60_000) return
        prefs(context).edit().putInt("working", working).putInt("waiting", waiting).putLong("at", now).apply()
        CrewWidget.update(context)
    }

    fun read(context: Context): Numbers? = prefs(context).let {
        if (it.contains("at")) Numbers(it.getInt("working", 0), it.getInt("waiting", 0), it.getLong("at", 0)) else null
    }

    fun clear(context: Context) { prefs(context).edit().clear().apply(); CrewWidget.update(context) }
}
