// The dial: a ring of thin ticks, lit for the share that works, with a few tall ones at its end.
package com.crew.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

@Composable
fun Dial(share: Float, modifier: Modifier = Modifier, ticks: Int = 64) {
    Canvas(modifier) {
        val r = size.minDimension / 2
        val end = (share.coerceIn(0f, 1f) * ticks).toInt()
        for (i in 0 until ticks) {
            val angle = i * 2 * PI / ticks - PI / 2
            val from = (end - i + ticks) % ticks
            val tall = from < 6
            val length = if (tall) (10 + (6 - from) * 2.4f).dp.toPx() else 10.dp.toPx()
            val outer = r - 12.dp.toPx() + if (tall) (length - 10.dp.toPx()) / 2 else 0f
            val at = { d: Float -> Offset(center.x + (cos(angle) * d).toFloat(), center.y + (sin(angle) * d).toFloat()) }
            drawLine(Crew.ink.copy(alpha = if (i <= end) 1f else 0.22f), at(outer - length), at(outer),
                strokeWidth = (if (tall) 3 else 2).dp.toPx(), cap = StrokeCap.Round)
        }
    }
}
