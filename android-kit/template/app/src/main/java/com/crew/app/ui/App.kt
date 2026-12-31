// Which page is on screen. A plain list is the back stack; no navigation library.
package com.crew.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.crew.app.data.Store
import com.crew.app.security.Pairing

sealed interface Screen {
    data object Home : Screen
    data class Chat(val id: String) : Screen
    data object Chats : Screen
    data object NewChat : Screen
    data object Settings : Screen
    data object Usage : Screen
    data object Computer : Screen
}

/** `link`: a crew:// link the app was opened with. */
@Composable
fun App(store: Store, link: String?, linkUsed: () -> Unit) {
    var stack by remember { mutableStateOf(listOf<Screen>(Screen.Home)) }
    var asking by remember { mutableStateOf<Pairing?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val open: (Screen) -> Unit = { stack = stack + it }
    fun take(text: String) {
        val pairing = Pairing.fromLink(text)
        asking = pairing
        error = if (pairing == null) "That is not a Crew pairing code." else null
    }
    LaunchedEffect(link) { if (link != null) { take(link); linkUsed() } }
    // Ask the computer only while the app is on screen.
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(store.paired, store.demo) {
        if (store.paired) owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { store.follow() }
    }
    BackHandler(stack.size > 1) { stack = stack.dropLast(1) }

    Box(Modifier.fillMaxSize().background(Crew.page).safeDrawingPadding()) {
        if (!store.paired) PairScreen(error, ::take) { store.startDemo() }
        else when (val screen = stack.last()) {
            Screen.Home -> Home(store, open)
            is Screen.Chat -> ChatPage(store, screen.id)
            Screen.Chats -> ChatsPage(store, open)
            Screen.NewChat -> NewChatPage(store, open)
            Screen.Settings -> SettingsPage(store, open)
            Screen.Usage -> UsagePage(store)
            Screen.Computer -> ComputerPage(store)
        }
    }

    // A link can come from anywhere, so nothing is saved without a yes.
    asking?.let { pairing ->
        AlertDialog(
            onDismissRequest = { asking = null },
            title = { Text("Pair with ${pairing.name}?") },
            text = { Text("Only say yes to a code from your own computer. This replaces the current pairing.") },
            confirmButton = { TextButton({ store.pair(pairing); asking = null; stack = listOf(Screen.Home) }) { Text("Pair") } },
            dismissButton = { TextButton({ asking = null }) { Text("Cancel") } },
        )
    }
}
