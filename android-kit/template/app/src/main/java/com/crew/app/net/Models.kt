// The shapes of the computer's answers (apple/Shared/Models.swift). Unknown fields are ignored.
package com.crew.app.net

import kotlinx.serialization.Serializable
import kotlinx.serialization.SerialName

@Serializable data class Team(val total: Int = 0, val working: Int = 0, val waiting: Int = 0, val done: Int = 0, val failed: Int = 0)
@Serializable data class Agent(
    val id: String, val kind: String = "other", val tool: String = "", val title: String = "", val doing: String = "",
    val project: String = "", val machine: String = "", val state: String = "idle", val at: Long = 0,
    val canSend: Boolean = false, val canStop: Boolean = false, val approvalId: String? = null, val parentId: String? = null,
    val model: String? = null, val effort: String? = null, val team: Team? = null, val openOnMac: Boolean? = null,
    val canQueue: Boolean? = null, val queued: Int? = null, val canSteer: Boolean? = null, val canFork: String? = null,
    val forkedFrom: String? = null, val context: ContextUse? = null, val account: String? = null, val mode: String? = null,
    val harness: String? = null, val where: String? = null, val offline: Boolean? = null,
) {
    val isChief get() = id == "chief"
}
@Serializable data class ContextUse(val used: Double = 0.0, val max: Double? = null)
@Serializable data class Choice(val label: String, val description: String? = null)
@Serializable data class Question(val question: String, val header: String? = null, val multiSelect: Boolean = false, val options: List<Choice> = emptyList())
@Serializable data class Approval(
    val id: String, val agentId: String? = null, val project: String = "", val title: String = "", val detail: String = "",
    val note: String? = null, val truncated: Boolean = true, val at: Long = 0, val questions: List<Question>? = null, val plan: Boolean? = null,
)
@Serializable data class Machine(val name: String, val connected: Boolean = false, val note: String? = null)
@Serializable data class Hands(
    val id: String, val agentId: String? = null, val project: String = "", val reason: String = "", val app: String? = null,
    val url: String? = null, val at: Long = 0,
)
@Serializable data class CrewState(
    val rev: String = "", val at: Long = 0, val away: Boolean = false, val machines: List<Machine> = emptyList(),
    val agents: List<Agent> = emptyList(), val approvals: List<Approval> = emptyList(), val hands: List<Hands>? = null,
) {
    /** Chats nobody else in the list started. */
    val leads: List<Agent>
        get() { val ids = agents.map { it.id }.toSet(); return agents.filter { it.parentId == null || it.parentId !in ids } }
}

@Serializable data class DiffLine(val sign: String, val text: String)
@Serializable data class ChatAction(val id: String, val label: String)
@Serializable data class StepImage(val id: String, val name: String = "", val w: Int? = null, val h: Int? = null)
@Serializable data class ChatMessage(
    val id: String, val role: String, val text: String = "", val status: String? = null, val at: Long? = null,
    val name: String? = null, val output: String? = null, val diff: List<DiffLine>? = null,
    val actions: List<ChatAction>? = null, val card: String? = null, val images: List<StepImage>? = null,
)
@Serializable data class LiveTurn(val verb: String = "", val startedAt: Long = 0, val tokens: Long? = null)
@Serializable data class Queued(
    val id: String, val text: String = "", val at: Long = 0, val failed: String? = null, val sending: Boolean? = null,
    val files: Int? = null, val names: List<String>? = null,
)
@Serializable data class Chat(
    val agent: String, val messages: List<ChatMessage> = emptyList(), val rev: String? = null,
    val live: LiveTurn? = null, val queued: List<Queued>? = null,
)

@Serializable data class LimitWindow(val name: String, val used: Double, val resetsAt: Long? = null)
@Serializable data class ToolLimit(val id: String, val windows: List<LimitWindow> = emptyList(), val state: String = "unknown", val why: String? = null)
@Serializable data class Limits(val at: Long = 0, val tools: List<ToolLimit> = emptyList())
@Serializable data class Account(
    val id: String, val tool: String, val label: String = "", val name: String = "", val state: String = "",
    val signedIn: Boolean = false, val windows: List<LimitWindow> = emptyList(), val source: String? = null, val resumeAt: Long? = null,
)
@Serializable data class Logins(val accounts: List<Account> = emptyList())

@Serializable data class MachineHealth(
    val name: String, val platform: String? = null, val heat: Double? = null, val cpu: Double? = null,
    val memUsed: Double? = null, val memTotal: Double? = null, val diskFree: Double? = null, val diskTotal: Double? = null,
    val battery: Double? = null,
)
@Serializable data class Health(val machines: List<MachineHealth> = emptyList())

@Serializable data class Brief(val text: String = "", val at: Long = 0)
@Serializable data class ProjectPlace(val place: String, val ok: Boolean = false, val why: String? = null)
@Serializable data class Project(val id: String, val name: String = "")
@Serializable data class ProjectList(val projects: List<Project> = emptyList())
@Serializable data class ProjectOptions(val places: List<ProjectPlace> = emptyList())

@Serializable data class JobLine(val text: String = "", val status: String? = null)
@Serializable data class Job(
    val id: String = "", val state: String = "", val lines: List<JobLine> = emptyList(), val agentId: String? = null,
    val error: String? = null, val rev: String? = null,
)
@Serializable data class JobStarted(val job: String)

// What is sent.
@Serializable data class StartBody(
    val id: String, val place: String, val harness: String, val task: String, val requestId: String,
    val model: String? = null, val effort: String? = null,
)
@Serializable data class SendBody(val agent: String, val text: String, val requestId: String)
@Serializable data class AnswerBody(val approval: String, val behavior: String, val answers: Map<String, String>? = null)
@Serializable data class StopBody(val agent: String)
@Serializable data class AwayBody(@SerialName("on") val on: Boolean)
@Serializable data class Failure(val error: String? = null, val code: String? = null)
