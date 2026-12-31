// Pairing: scan the code, or open a crew:// link. Both ask before anything is saved (see App.kt).
package com.crew.app.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.*
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

@Composable
fun PairScreen(error: String?, link: (String) -> Unit, demo: () -> Unit) {
    var typed by remember { mutableStateOf("") }
    val scan = rememberLauncherForActivityResult(ScanContract()) { result -> result.contents?.let(link) }
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("Pair with your computer", style = Crew.title)
        Text("1. On your computer, open Crew.\n2. Choose Connect iPhone. It works for Android too.\n3. Scan the code here.", style = Crew.body)
        Text("Your phone and computer must reach each other on the network.", style = Crew.small, color = Crew.dim)
        Pill("Scan the code", Crew.ink, Crew.page, modifier = Modifier.fillMaxWidth()) {
            scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setBeepEnabled(false).setOrientationLocked(false).setPrompt(""))
        }
        OutlinedTextField(typed, { typed = it }, Modifier.fillMaxWidth(), placeholder = { Text("or paste the crew:// link") }, singleLine = true)
        Pill("Pair", Crew.raised, Crew.ink, typed.isNotBlank(), Modifier.fillMaxWidth()) { link(typed) }
        error?.let { Text(it, style = Crew.small, color = Crew.red) }
        Pill("Try with example data", Crew.page, Crew.dim, modifier = Modifier.fillMaxWidth(), onClick = demo)
    }
}
