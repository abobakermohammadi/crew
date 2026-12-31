// SECURITY FILE. Do not edit. The home screen widget: two numbers and how old they are. No text from a chat, no Allow.
package com.crew.app.notify

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import com.crew.app.MainActivity
import com.crew.app.R
import java.text.DateFormat
import java.util.Date

class CrewWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = draw(context, manager, ids)

    companion object {
        fun update(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            draw(context, manager, manager.getAppWidgetIds(ComponentName(context, CrewWidget::class.java)))
        }

        private fun draw(context: Context, manager: AppWidgetManager, ids: IntArray) {
            if (ids.isEmpty()) return
            val numbers = Counts.read(context)
            val views = RemoteViews(context.packageName, R.layout.widget)
            views.setTextViewText(R.id.big, numbers?.working?.toString() ?: "–")
            val old = numbers == null || System.currentTimeMillis() - numbers.at > 30 * 60_000
            val line = when {
                numbers == null -> "Open Crew"
                old -> "since " + DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(numbers.at))
                numbers.waiting > 0 -> "${numbers.waiting} need you"
                else -> "working"
            }
            views.setTextViewText(R.id.small, line)
            val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
            views.setOnClickPendingIntent(R.id.all, open)
            manager.updateAppWidget(ids, views)
        }
    }
}
