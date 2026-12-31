// The pixel creatures, the same rows as apple/Shared/Sprites.swift. '#' is body, 'o' an eye (left empty).
package com.crew.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color

private val sprites = mapOf(
    "claude" to listOf("..##############..", "..##############..", "..###o######o###..", "#####o######o#####", "##################", "..##############..", "..##############..", "..##############..", "..##############..", "...#.#......#.#...", "...#.#......#.#..."),
    "codex" to listOf("....########....", "..############..", ".##############.", "################", "###o############", "####o###########", "###o###oooo#####", "################", ".##############.", "..############..", "...##......##...", "...##......##..."),
    "antigravity" to listOf(".......##.......", "......####......", ".....######.....", "....########....", "....#o####o#....", "...##o####o##...", "..############..", ".##############.", "#####......#####", "###..........###", "......#..#......", ".......##......."),
    "orca" to listOf("....#.#........#.#", ".....#.........###", "..#########.....#.", ".############..##.", "##o#############..", "##o#############..", "################..", ".##############...", "..############....", "...##....##......."),
    "other" to listOf("..##########..", "..##########..", "..#oo####oo#..", "..#oo####oo#..", "..##########..", "..###oooo###..", "..##########..", "...##....##..."),
)

@Composable
fun Creature(kind: String, color: Color, modifier: Modifier = Modifier) {
    val rows = sprites[kind] ?: sprites.getValue("other")
    Canvas(modifier) {
        val wide = rows.maxOf { it.length }
        val px = minOf(size.width / wide, size.height / rows.size)
        val left = (size.width - px * wide) / 2
        val top = (size.height - px * rows.size) / 2
        rows.forEachIndexed { y, row ->
            row.forEachIndexed { x, c ->
                // A hair bigger than a pixel, so no seams show between them.
                if (c == '#') drawRect(color, Offset(left + x * px, top + y * px), Size(px + 0.5f, px + 0.5f))
            }
        }
    }
}
