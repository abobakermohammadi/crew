// SECURITY FILE. Do not edit. Notifications without any Google service or push key: while "Keep watching" is on,
// this service asks the paired computer itself. No chat text, no command, no names, and no Allow or any other
// action: a tap only opens the app. Android stops it on force stop and reboot, and battery savers may delay it.
package com.crew.app.notify

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import com.crew.app.MainActivity
import com.crew.app.R
import com.crew.app.net.Gateway
import com.crew.app.net.state
import com.crew.app.security.TokenStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class Watcher : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null
    private var known: Set<String>? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(ONGOING, "Watching", NotificationManager.IMPORTANCE_LOW))
        manager.createNotificationChannel(NotificationChannel(NEEDS, "Needs you", NotificationManager.IMPORTANCE_HIGH))
        val first = note(ONGOING, "Watching your computer", true)
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, first, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else startForeground(1, first)
        val pairing = TokenStore(this).load()
        if (pairing == null) { stopSelf(); return START_NOT_STICKY }
        if (job == null) job = scope.launch { watch(Gateway(pairing), manager) }
        return START_STICKY
    }

    private suspend fun watch(gateway: Gateway, manager: NotificationManager) {
        var since: String? = null
        while (true) {
            try {
                val state = gateway.state(since, if (since == null) 0 else 25)
                since = state.rev
                Counts.save(this, state)
                val (working, waiting) = Counts.of(state)
                manager.notify(1, note(ONGOING, "$working working, $waiting need you", true))
                val ids = state.approvals.map { it.id }.toSet() + (state.hands ?: emptyList()).map { it.id }
                if (known != null && (ids - known!!).isNotEmpty()) manager.notify(2, note(NEEDS, "A chat needs you", false))
                if (ids.isEmpty()) manager.cancel(2)
                known = ids
                delay(1_000)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                manager.notify(1, note(ONGOING, "Can't reach your computer", true))
                since = null
                delay(30_000)
            }
        }
    }

    private fun note(channel: String, text: String, ongoing: Boolean): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, channel).setSmallIcon(R.drawable.mark).setContentTitle("Crew").setContentText(text)
            .setContentIntent(open).setOngoing(ongoing).setOnlyAlertOnce(true).setAutoCancel(!ongoing)
            .setVisibility(Notification.VISIBILITY_PRIVATE).build()
    }

    override fun onDestroy() { scope.cancel() }

    companion object {
        private const val ONGOING = "watching"
        private const val NEEDS = "needs"
        fun on(context: Context) = context.getSharedPreferences("crew.watch", MODE_PRIVATE).getBoolean("on", false)
        /** Call from the app while it is on screen. */
        fun start(context: Context) {
            context.getSharedPreferences("crew.watch", MODE_PRIVATE).edit().putBoolean("on", true).apply()
            context.startForegroundService(Intent(context, Watcher::class.java))
        }
        fun stop(context: Context) {
            context.getSharedPreferences("crew.watch", MODE_PRIVATE).edit().putBoolean("on", false).apply()
            context.stopService(Intent(context, Watcher::class.java))
        }
    }
}
