// The routes, one line each. A missing route: add a line here the same way, and its shape in Models.kt.
package com.crew.app.net

import java.util.UUID
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString

private inline fun <reified T> read(text: String): T =
    runCatching { crewJson.decodeFromString<T>(text) }.getOrNull()
        ?: throw CrewException("Your computer sent something Crew can't read. Update both.")

suspend fun Gateway.state(since: String?, wait: Int): CrewState = read(call("GET", "v1/state",
    buildMap { if (!since.isNullOrEmpty()) put("since", since); if (wait > 0) put("wait", "$wait") },
    timeout = if (wait > 0) (wait + 10) * 1000 else 6_000))

suspend fun Gateway.chat(agent: String, since: String? = null, wait: Int = 0): Chat = read(call("GET", "v1/chat",
    buildMap { put("agent", agent); put("limit", "60"); if (!since.isNullOrEmpty()) put("since", since); if (wait > 0) put("wait", "$wait") },
    timeout = if (wait > 0) (wait + 10) * 1000 else 15_000))

/** Make the id once for a message and keep it for every retry: the computer never says the same id twice. */
suspend fun Gateway.send(agent: String, text: String, requestId: UUID) {
    call("POST", "v1/send", body = crewJson.encodeToString(SendBody(agent, text, requestId.toString().uppercase())), timeout = 180_000)
}

suspend fun Gateway.answer(approval: String, allow: Boolean, answers: Map<String, String>? = null) {
    call("POST", "v1/answer", body = crewJson.encodeToString(AnswerBody(approval, if (allow) "allow" else "deny", answers)))
}

suspend fun Gateway.stop(agent: String) { call("POST", "v1/stop", body = crewJson.encodeToString(StopBody(agent))) }
suspend fun Gateway.setAway(on: Boolean) { call("POST", "v1/away", body = crewJson.encodeToString(AwayBody(on))) }
suspend fun Gateway.limits(): Limits = read(call("GET", "v1/limits", timeout = 20_000))
suspend fun Gateway.logins(): Logins = read(call("GET", "v1/logins"))
suspend fun Gateway.health(): Health = read(call("GET", "v1/health", timeout = 20_000))
suspend fun Gateway.brief(): Brief = read(call("GET", "v1/brief", timeout = 45_000))
suspend fun Gateway.projects(): ProjectList = read(call("GET", "v1/projects", timeout = 30_000))
suspend fun Gateway.projectOptions(id: String): ProjectOptions = read(call("GET", "v1/projects/options", mapOf("id" to id), timeout = 30_000))

/** Starts a chat in a project. Keep the same requestId on every retry. Then read `job` until done or failed. */
suspend fun Gateway.start(body: StartBody): String = read<JobStarted>(call("POST", "v1/projects/start", body = crewJson.encodeToString(body), timeout = 60_000)).job
suspend fun Gateway.job(id: String, since: String = "0"): Job = read(call("GET", "v1/jobs", mapOf("id" to id, "since" to since, "wait" to "15"), timeout = 25_000))
