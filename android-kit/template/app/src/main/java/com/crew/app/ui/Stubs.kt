// Pages still to build. Each names its step in STEPS.md. Move a page into its own file when you build it.
package com.crew.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.crew.app.data.Store

@Composable
private fun Stub(name: String, step: Int) {
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(name, style = Crew.title)
        Text("Not built yet: STEPS.md, step $step.", style = Crew.body, color = Crew.dim)
    }
}

@Composable fun ChatPage(store: Store, id: String) = Stub("Chat", 2)
@Composable fun ChatsPage(store: Store, open: (Screen) -> Unit) = Stub("All chats", 6)
@Composable fun NewChatPage(store: Store, open: (Screen) -> Unit) = Stub("New chat", 7)
@Composable fun SettingsPage(store: Store, open: (Screen) -> Unit) = Stub("Settings", 8)
@Composable fun UsagePage(store: Store) = Stub("Usage and accounts", 9)
@Composable fun ComputerPage(store: Store) = Stub("This computer", 10)
