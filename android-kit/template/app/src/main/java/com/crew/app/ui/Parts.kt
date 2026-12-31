// Small shared pieces. Use these, do not make new buttons.
package com.crew.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun Round(mark: String, onClick: () -> Unit) {
    Box(Modifier.size(46.dp).clip(CircleShape).background(Crew.raised).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Text(mark, fontSize = 20.sp, color = Crew.ink)
    }
}

@Composable
fun Pill(label: String, fill: Color, text: Color, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        modifier.heightIn(min = 46.dp).clip(CircleShape).background(fill).alpha(if (enabled) 1f else 0.4f)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Text(label, style = Crew.body, fontWeight = FontWeight.SemiBold, color = text) }
}
