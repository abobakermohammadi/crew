// THE EXAMPLE PAGE. Copy its shape for every other page: read from the Store, show loading, empty, error and
// offline, plain words, nothing that jumps.
package com.crew.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.crew.app.data.Store
import com.crew.app.net.Agent
import com.crew.app.net.Approval
import com.crew.app.security.Safety
import java.util.Calendar
import kotlinx.coroutines.launch

@Composable
fun Home(store: Store, open: (Screen) -> Unit) {
    val chats = store.state.leads.filter { !it.isChief }
    val running = chats.filter { it.state == "working" || (it.team?.working ?: 0) > 0 }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Column(Modifier.padding(horizontal = 22.dp, vertical = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(greeting(), style = Crew.title, modifier = Modifier.weight(1f))
                Round("⚙") { open(Screen.Settings) }
                Spacer(Modifier.width(8.dp))
                Round("+") { open(Screen.NewChat) }
            }
            store.problem?.let {
                Text(it, style = Crew.small, color = Crew.dim, modifier = Modifier.padding(top = 8.dp).fillMaxWidth())
            }
            Box(Modifier.fillMaxWidth().height(290.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(252.dp).clip(CircleShape).clickable { open(Screen.Chats) }, contentAlignment = Alignment.Center) {
                    Dial(if (chats.isEmpty()) 0f else running.size.toFloat() / chats.size, Modifier.fillMaxSize())
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        when {
                            !store.loaded -> Text("Asking your computer…", style = Crew.small, color = Crew.dim)
                            running.isEmpty() -> Text("All quiet", fontSize = 34.sp, fontWeight = FontWeight.ExtraLight)
                            else -> {
                                Text("${running.size}", fontSize = 76.sp, fontWeight = FontWeight.ExtraLight)
                                Text("working for you", style = Crew.small, color = Crew.dim)
                            }
                        }
                    }
                }
            }
        }
        // The light sheet.
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 8.dp).heightIn(min = 420.dp)
                .clip(RoundedCornerShape(32.dp)).background(Crew.ink).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            store.state.approvals.firstOrNull()?.let { approval -> key(approval.id) { Request(store, approval, store.state.approvals.size) } }
            Column {
                Text("Working now  ›", style = Crew.headline, color = Crew.sheetInk,
                    modifier = Modifier.clickable { open(Screen.Chats) }.padding(vertical = 11.dp))
                running.forEach { AgentRow(it) { open(Screen.Chat(it.id)) } }
                if (running.isEmpty()) Text("Nobody is running. A new chat wakes them.", style = Crew.small, color = Crew.sheetDim)
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

/** The whole text, always. Allow only when Safety says so; a long one scrolls with the page, so it is all there. */
@Composable
private fun Request(store: Store, approval: Approval, count: Int) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    // Text without a line limit is complete. If you ever limit or clip it, this must become false.
    val mayAllow = Safety.mayAllow(approval.detail, approval.truncated, !approval.questions.isNullOrEmpty(), seenAll = true, live = store.live)
    fun answer(allow: Boolean) {
        busy = true
        scope.launch { error = store.answer(approval.id, allow); busy = false }
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(approval.title.ifEmpty { "A request" } + " in " + approval.project + if (count > 1) "  1 of $count" else "",
            style = Crew.body, color = Crew.sheetInk)
        Text(approval.detail, style = Crew.small, fontFamily = FontFamily.Monospace, color = Crew.sheetDim)
        if (!mayAllow) Text("Answer this one on your computer.", style = Crew.small, color = Crew.sheetInk)
        error?.let { Text(it, style = Crew.small, color = Crew.sheetInk) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill("Decline", Crew.sheetRaised, Crew.sheetInk, !busy && store.live, Modifier.weight(1f)) { answer(false) }
            if (mayAllow) Pill("Allow", Crew.sheetInk, Crew.ink, !busy, Modifier.weight(1f)) { answer(true) }
        }
    }
}

@Composable
private fun AgentRow(agent: Agent, open: () -> Unit) {
    Column {
        Box(Modifier.fillMaxWidth().height(1.dp).background(Crew.sheetLine))
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).clickable(onClick = open).padding(vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Creature(agent.kind, Crew.sheetInk, Modifier.size(28.dp, 23.dp))
            Column(Modifier.weight(1f)) {
                Text(agent.title, style = Crew.body, fontWeight = FontWeight.SemiBold, color = Crew.sheetInk, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(agent.doing.ifEmpty { agent.project }, style = Crew.small, color = Crew.sheetDim, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

private fun greeting() = when (Calendar.getInstance().get(Calendar.HOUR_OF_DAY)) {
    in 5..11 -> "Morning, bro."
    in 12..17 -> "Afternoon, bro."
    else -> "Evening, bro."
}
