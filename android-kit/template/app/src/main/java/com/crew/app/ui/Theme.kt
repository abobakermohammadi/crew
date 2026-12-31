// The iPhone's neutral greys (apple/Shared/Theme.swift, Ground). Dark page, cream sheet. No tint anywhere.
package com.crew.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

object Crew {
    val page = Color(0xFF171717)
    val box = Color(0xFF242424)
    val raised = Color(0xFF303030)
    val bubble = Color(0xFF2A2A2A)
    /** Text and every light part; also the sheet. */
    val ink = Color(0xFFF2F0EB)
    val dim = ink.copy(alpha = 0.62f)
    val line = Color.White.copy(alpha = 0.09f)
    /** Real warnings only. */
    val red = Color(0xFFF06A6A)
    val claude = Color(0xFFD97757)
    val google = Color(0xFF5B9BF0)

    // On the cream sheet.
    val sheetInk = page
    val sheetDim = page.copy(alpha = 0.72f)
    val sheetRaised = page.copy(alpha = 0.10f)
    val sheetLine = page.copy(alpha = 0.10f)

    val title = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
    val headline = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
    val body = TextStyle(fontSize = 16.sp)
    val small = TextStyle(fontSize = 13.sp)
}

@Composable
fun CrewTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Crew.ink, onPrimary = Crew.page, background = Crew.page, onBackground = Crew.ink,
            surface = Crew.page, onSurface = Crew.ink, error = Crew.red,
        ),
        typography = Typography(bodyLarge = Crew.body),
        content = content,
    )
}
