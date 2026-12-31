// SECURITY FILE. Do not edit. Every other route the app may use, with its body and answer, as the iPhone sends them
// (apple/Shared/GatewayClient+*.swift). Shapes: MoreModels.kt. Rooms: RoomRoutes.kt.
package com.crew.app.net

import android.util.Base64
import java.util.UUID
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.putJsonObject

inline fun <reified T> parse(text: String): T =
    runCatching { crewJson.decodeFromString<T>(text) }.getOrNull()
        ?: throw CrewException("Your computer sent something Crew can't read. Update both.")

internal suspend inline fun <reified T> Gateway.ask(path: String, query: Map<String, String?> = emptyMap(), timeout: Int = 30_000): T =
    parse(call("GET", path, query.mapNotNull { (k, v) -> v?.let { k to it } }.toMap(), timeout = timeout))

internal suspend fun Gateway.tell(path: String, timeout: Int = 30_000, body: JsonObjectBuilder.() -> Unit): String =
    call("POST", path, body = buildJsonObject(body).toString(), timeout = timeout)

// Chats
suspend fun Gateway.stepImage(id: String, small: Boolean): ByteArray =
    bytes("GET", "v1/artifact", buildMap { put("id", id); if (small) put("size", "small") }, timeout = 90_000)

/** `steer`: into the running answer. `interrupt`: stop it and send now. Neither: it waits its turn. */
suspend fun Gateway.sendNow(agent: String, text: String, requestId: UUID, steer: Boolean = false, interrupt: Boolean = false): SendResult =
    parse(tell("v1/send", 180_000) {
        put("agent", agent); put("text", text); put("requestId", requestId.toString().uppercase())
        if (steer) put("steer", true)
        if (interrupt) put("interrupt", true)
    })

const val MAX_FILES = 4
const val MAX_FILE_BYTES = 20 * 1024 * 1024

private fun JsonObjectBuilder.files(files: List<Pair<String, ByteArray>>) {
    if (files.size > MAX_FILES || files.sumOf { it.second.size } > MAX_FILE_BYTES)
        throw CrewException("At most 4 files and 20 MB together.")
    putJsonArray("attachments") {
        files.forEach { (name, data) -> addJsonObject { put("name", name); put("data", Base64.encodeToString(data, Base64.NO_WRAP)) } }
    }
}

suspend fun Gateway.sendFiles(agent: String, text: String, requestId: UUID, files: List<Pair<String, ByteArray>>): SendResult =
    parse(tell("v1/send", 180_000) { put("agent", agent); put("text", text); put("requestId", requestId.toString().uppercase()); files(files) })

/** Files for a chat that does not exist yet (and for rooms): the computer answers with their paths, to put in the text. */
suspend fun Gateway.uploadFiles(files: List<Pair<String, ByteArray>>, onlyPictures: Boolean): Paths =
    parse(tell(if (onlyPictures) "v1/picture-notes" else "v1/start-files", 180_000) { files(files) })

/** `id`: the waiting message. `text`: change it. `remove`: take it back. `edit`: take it back to edit. */
suspend fun Gateway.queueChange(agent: String, id: String, text: String? = null, remove: Boolean = false, edit: Boolean = false) {
    tell("v1/queue") { put("agent", agent); put("id", id); text?.let { put("text", it) }; if (remove) put("remove", true); if (edit) put("edit", true) }
}
suspend fun Gateway.queueFile(agent: String, id: String, index: Int): ByteArray =
    bytes("GET", "v1/queue/file", mapOf("agent" to agent, "id" to id, "index" to "$index"), timeout = 60_000)

suspend fun Gateway.fork(agent: String, messageId: String?, requestId: UUID): String =
    parse<JobStarted>(tell("v1/chat/fork", 60_000) { put("agent", agent); messageId?.let { put("messageId", it) }; put("requestId", requestId.toString().uppercase()) }).job
suspend fun Gateway.undoLook(agent: String, text: String, at: Long?): UndoLook =
    ask("v1/chat/undo", mapOf("agent" to agent, "text" to text.take(300), "at" to at?.toString()), 60_000)
suspend fun Gateway.undo(agent: String, turn: String): UndoDone = parse(tell("v1/chat/undo", 60_000) { put("agent", agent); put("turn", turn) })

suspend fun Gateway.commands(agent: String? = null, harness: String? = null, project: String? = null): SlashCommands =
    ask("v1/chat/commands", mapOf("agent" to agent, "harness" to harness, "project" to project), 90_000)
suspend fun Gateway.mentionFiles(agent: String? = null, project: String? = null): MentionFiles =
    ask("v1/chat/files", mapOf("agent" to agent, "project" to project))

suspend fun Gateway.harnesses(place: String? = null): HarnessList = ask("v1/harnesses", mapOf("place" to place))
/** `scope`: "message", "chat" or "project". */
suspend fun Gateway.setModel(agent: String, harness: String, model: String?, effort: String?, scope: String): SessionChange =
    parse(tell("v1/session/config", 60_000) { put("agent", agent); put("harness", harness); model?.let { put("model", it) }; effort?.let { put("effort", it) }; put("scope", scope) })
/** "full" only after the person said yes to the words about it. */
suspend fun Gateway.setMode(agent: String, mode: String, confirmedFull: Boolean) {
    if (mode == "full" && !confirmedFull) throw CrewException("Full access needs a yes first.")
    tell("v1/session/config", 60_000) { put("agent", agent); put("mode", mode); put("scope", "chat"); if (mode == "full") put("confirmFull", true) }
}

suspend fun Gateway.limitStop(agent: String): LimitStop = ask("v1/chat/limit", mapOf("agent" to agent))
suspend fun Gateway.limitChoose(agent: String, what: String, account: String? = null) {
    tell("v1/chat/limit", 180_000) { put("agent", agent); put("do", what); account?.let { put("account", it) } }
}

suspend fun Gateway.space(agent: String): ChatSpace = ask("v1/chat/space", mapOf("agent" to agent))
suspend fun Gateway.claudeApp(agent: String, on: Boolean) { tell("v1/chat/app", 60_000) { put("agent", agent); put("on", on) } }
suspend fun Gateway.handoff(from: String, to: String, note: String?): Draft =
    parse(tell("v1/handoff", 90_000) { put("from", from); put("to", to); note?.let { put("note", it) } })

// Work
suspend fun Gateway.changes(agent: String): Changes = ask("v1/changes", mapOf("agent" to agent))
suspend fun Gateway.tasks(agent: String): TaskList = ask("v1/tasks", mapOf("agent" to agent))
suspend fun Gateway.todos(agent: String): TodoList = ask("v1/todos", mapOf("agent" to agent))
suspend fun Gateway.artifacts(agent: String): ArtifactList = ask("v1/artifacts", mapOf("agent" to agent))
suspend fun Gateway.artifact(id: String): ByteArray = bytes("GET", "v1/artifact", mapOf("id" to id), timeout = 90_000)
suspend fun Gateway.files(project: String, path: String = "", hidden: Boolean = false): ProjectFiles =
    ask("v1/files", mapOf("project" to project, "path" to path, "hidden" to if (hidden) "1" else null))
suspend fun Gateway.file(project: String, path: String): ByteArray = bytes("GET", "v1/file", mapOf("project" to project, "path" to path), timeout = 30_000)

// Shared by the agents
suspend fun Gateway.feed(before: String? = null, saved: Boolean = false): FeedPage =
    ask("v1/feed", mapOf("limit" to "20", "before" to before, "saved" to if (saved) "1" else null))
suspend fun Gateway.feedImage(id: String, full: Boolean): ByteArray =
    bytes("GET", "v1/feed/image", mapOf("id" to id, "size" to if (full) "full" else "card"), timeout = 60_000)
suspend fun Gateway.saveFeed(id: String, on: Boolean) { tell("v1/feed/save") { put("id", id); put("on", on) } }
suspend fun Gateway.handsDone(id: String, done: Boolean) { tell("v1/hands") { put("id", id); put("result", if (done) "done" else "skipped") } }

// Numbers and machines
suspend fun Gateway.stats(range: String): UsageStats = ask("v1/stats", mapOf("range" to range))
suspend fun Gateway.codexAccounts(): CodexAccounts = ask("v1/accounts", timeout = 35_000)
suspend fun Gateway.closeProcess(machine: String, id: String, force: Boolean): CloseResult =
    parse(tell("v1/health/close") { put("machine", machine); put("id", id); if (force) put("force", true) })

/** what: add, rename, remove, default, confirm, cancel, hide, show. Answers with the new list. No password or token passes. */
suspend fun Gateway.changeLogins(what: String, tool: String? = null, id: String? = null, name: String? = null,
                                 account: String? = null, device: Boolean? = null, confirm: Boolean? = null): Logins =
    parse(tell("v1/logins", 45_000) {
        put("do", what); tool?.let { put("tool", it) }; id?.let { put("id", it) }; name?.let { put("name", it) }
        account?.let { put("account", it) }; device?.let { put("device", it) }; confirm?.let { put("confirm", it) }
    })

// Projects
suspend fun Gateway.startChat(project: String, place: String, harness: String, model: String?, effort: String?,
                              task: String, requestId: UUID, mode: String?, account: String?, confirmedFull: Boolean = false): String {
    if (mode == "full" && !confirmedFull) throw CrewException("Full access needs a yes first.")
    return parse<JobStarted>(tell("v1/projects/start", 60_000) {
        put("id", project); put("place", place); put("harness", harness); put("task", task); put("requestId", requestId.toString().uppercase())
        model?.let { put("model", it) }; effort?.let { put("effort", it) }; mode?.let { put("mode", it) }; account?.let { put("account", it) }
        if (mode == "full") put("confirmFull", true)
    }).job
}
suspend fun Gateway.moveChat(agent: String, place: String, includeUnsaved: Boolean, requestId: UUID): String =
    parse<JobStarted>(tell("v1/projects/move", 60_000) { put("agent", agent); put("place", place); put("includeUnsaved", includeUnsaved); put("requestId", requestId.toString().uppercase()) }).job
suspend fun Gateway.cleanUp(project: String, machine: String?): CleanUp =
    parse(tell("v1/projects/cleanup", 120_000) { put("id", project); machine?.let { put("machine", it) } })

// Alfred
suspend fun Gateway.chiefAction(id: String) { tell("v1/chief/action") { put("id", id) } }
suspend fun Gateway.chiefLink(url: String, note: String) { tell("v1/chief/media", 60_000) { put("url", url); put("text", note) } }
suspend fun Gateway.chiefPicture(requestId: UUID, text: String, name: String, data: ByteArray) {
    tell("v1/chief/media", 180_000) {
        put("requestId", requestId.toString().uppercase()); put("text", text)
        putJsonObject("picture") { put("name", name); put("data", Base64.encodeToString(data, Base64.NO_WRAP)) }
    }
}
suspend fun Gateway.memory(): AlfredMemory = ask("v1/chief/memory")
/** action: "accept", "correct", "forget", "pause". */
suspend fun Gateway.changeMemory(action: String, id: String? = null, body: String? = null, paused: Boolean? = null): AlfredMemory =
    parse(tell("v1/chief/memory") { put("action", action); id?.let { put("id", it) }; body?.let { put("body", it) }; paused?.let { put("paused", it) } })

// Voice. The recording is AAC in MP4; the computer turns it into words and sends nothing by itself.
suspend fun Gateway.warmVoice() { tell("v1/voice/warm") {} }
suspend fun Gateway.voice(audio: ByteArray, agent: String?): VoiceDraft =
    parse(String(bytes("POST", "v1/voice", buildMap { agent?.let { put("agent", it) } }, audio, "audio/mp4", 90_000), Charsets.UTF_8))

// Connectors. The sign-in happens in the computer's own browser. No key is typed on the phone.
suspend fun Gateway.plugins(): Plugins = ask("v1/plugins")
suspend fun Gateway.pluginsFound(): FoundPlugins = ask("v1/plugins/found")
/** action: connect, cancel, disconnect, dismiss, agent, everywhere, add (name and https url, the person typed them). */
suspend fun Gateway.changePlugin(action: String, id: String = "", agent: String? = null, on: Boolean? = null,
                                 name: String? = null, url: String? = null): Plugins {
    if (url != null && !url.startsWith("https://")) throw CrewException("The address has to start with https://")
    return parse(tell("v1/plugins", 45_000) {
        put("action", action); put("id", id); agent?.let { put("agent", it) }; on?.let { put("on", it) }
        name?.let { put("name", it) }; url?.let { put("url", it) }
    })
}
