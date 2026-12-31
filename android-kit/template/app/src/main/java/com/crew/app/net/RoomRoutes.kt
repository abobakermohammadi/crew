// SECURITY FILE. Do not edit. Rooms (apple/Shared/Rooms.swift). Pushing to a repository is never switched on from here.
package com.crew.app.net

import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import kotlinx.serialization.json.add

@Serializable data class RoomMember(
    val id: String, val role: String = "", val name: String = "", val harness: String = "", val model: String? = null,
    val effort: String? = null, val account: String? = null, val job: String = "", val state: String = "idle",
    val doing: String? = null, val agentId: String? = null, val where: String? = null, val machine: String? = null,
)
@Serializable data class RoomRules(val skills: List<String> = emptyList(), val always: List<String> = emptyList(), val maxWorkers: Int = 2, val newFeatures: String = "ask")
@Serializable data class Room(
    val id: String, val title: String = "", val goal: String = "", val style: String = "", val project: String = "", val projectId: String = "",
    val state: String = "paused", val round: Int = 0, val restingWhy: String? = null, val members: List<RoomMember> = emptyList(),
    val rules: RoomRules = RoomRules(),
)
@Serializable data class RoomList(val rooms: List<Room> = emptyList())
@Serializable data class RoomAttachment(val kind: String = "", val title: String = "", val ref: String = "")
@Serializable data class RoomMessage(
    val id: String, val at: Double = 0.0, val round: Int = 0, val from: String = "", val to: List<String> = emptyList(),
    val kind: String = "say", val text: String = "", val attachments: List<RoomAttachment> = emptyList(),
)
@Serializable data class RoomTask(val id: String, val round: Int = 0, val title: String = "", val member: String = "", val state: String = "next")
@Serializable data class RoomIdea(val id: String, val from: String = "", val title: String = "", val why: String = "", val state: String = "new")
@Serializable data class RoomResult(val id: String, val round: Int = 0, val title: String = "", val note: String = "", val image: String? = null)
@Serializable data class RoomCard(
    val id: String, val from: String = "owner", val words: String = "", val title: String = "", val column: String = "next",
    val order: Double = 0.0, val proof: String? = null, val why: String? = null,
)
@Serializable data class RoomUpdate(
    val rev: String = "", val room: Room, val messages: List<RoomMessage> = emptyList(), val tasks: List<RoomTask> = emptyList(),
    val ideas: List<RoomIdea> = emptyList(), val results: List<RoomResult> = emptyList(), val cards: List<RoomCard> = emptyList(),
)
@Serializable data class RoomSaved(val rules: RoomRules? = null, val members: List<RoomMember> = emptyList())
@Serializable private data class RoomEnvelope(val room: Room)
/** Rooms are sent with every field, defaults too. */
private val whole = Json { encodeDefaults = true; explicitNulls = false }

private fun id(value: String) = value.also { if (!it.all { c -> c.isLetterOrDigit() || c == '-' || c == '_' }) throw CrewException("That room is not there.") }

suspend fun Gateway.rooms(): RoomList = ask("v1/rooms")
/** Long poll, like the chat: with `since` it holds until something changes. The first read has no `since`. */
suspend fun Gateway.room(room: String, since: String? = null, wait: Int = 0): RoomUpdate =
    ask("v1/rooms/${id(room)}", mapOf("since" to since, "wait" to if (wait > 0) "$wait" else null), (wait + 10) * 1000)
suspend fun Gateway.createRoom(title: String, goal: String, style: String, projectId: String, members: List<RoomMember>,
                               rules: RoomRules, stopAt: Int, requestId: UUID): Room =
    parse<RoomEnvelope>(tell("v1/rooms", 60_000) {
        put("title", title); put("goal", goal); put("style", style); put("projectId", projectId)
        put("members", whole.encodeToJsonElement(members)); put("rules", whole.encodeToJsonElement(rules))
        put("push", false); put("stopAt", stopAt); put("useAllAccounts", false); put("allowCodexWorkers", false)
        put("requestId", requestId.toString().uppercase())
    }).room
suspend fun Gateway.say(room: String, text: String, to: List<String>?, requestId: UUID) {
    tell("v1/rooms/${id(room)}/say") { put("text", text); to?.let { list -> putJsonArray("to") { list.forEach { add(it) } } }; put("requestId", requestId.toString().uppercase()) }
}
/** answer: "yes", "later" or "no". */
suspend fun Gateway.answerIdea(room: String, idea: String, answer: String) { tell("v1/rooms/${id(room)}/idea") { put("idea", idea); put("answer", answer) } }
/** action: "start", "pause", "resume" or "done". */
suspend fun Gateway.roomControl(room: String, action: String) { tell("v1/rooms/${id(room)}/control") { put("do", action) } }
/** One change to the board. Use exactly one of add, move (column, before), now, words, remove. */
suspend fun Gateway.roomCard(room: String, requestId: UUID, card: String? = null, add: String? = null, column: String? = null,
                             before: String? = null, now: Boolean? = null, words: String? = null, remove: Boolean? = null) {
    tell("v1/rooms/${id(room)}/card") {
        card?.let { put("id", it) }
        add?.let { putJsonObject("add") { put("words", it) } }
        column?.let { c -> putJsonObject("move") { put("column", c); before?.let { put("before", it) } } }
        now?.let { put("now", it) }; words?.let { put("words", it) }; remove?.let { put("remove", it) }
        put("requestId", requestId.toString().uppercase())
    }
}
suspend fun Gateway.roomFile(room: String, ref: String): ByteArray = bytes("GET", "v1/rooms/${id(room)}/file", mapOf("ref" to ref), timeout = 60_000)
suspend fun Gateway.roomSaved(): RoomSaved = ask("v1/rooms/rules")
suspend fun Gateway.saveRoom(saved: RoomSaved) { call("POST", "v1/rooms/rules", body = crewJson.encodeToString(saved)) }
