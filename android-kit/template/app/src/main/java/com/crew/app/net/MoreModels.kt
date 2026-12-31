// Shapes for MoreRoutes.kt. Unknown fields are ignored; a field you do not see here may be added.
package com.crew.app.net

import kotlinx.serialization.Serializable

@Serializable data class SendResult(val ok: Boolean = false, val queued: Boolean? = null, val steered: Boolean? = null, val interrupted: Boolean? = null)
@Serializable data class Paths(val paths: List<String> = emptyList())
@Serializable data class UndoFile(val path: String, val action: String = "")
@Serializable data class UndoLook(val available: Boolean = false, val turn: String? = null, val files: List<UndoFile>? = null, val kept: List<String>? = null)
@Serializable data class UndoDone(val restored: List<String> = emptyList(), val kept: List<String> = emptyList(), val undo: String = "")
@Serializable data class SlashCommand(val name: String, val about: String = "", val hint: String? = null, val source: String = "")
@Serializable data class SlashCommands(val commands: List<SlashCommand> = emptyList(), val note: String? = null)
@Serializable data class MentionFile(val path: String, val kind: String = "")
@Serializable data class MentionFiles(val names: List<MentionFile> = emptyList(), val truncated: Boolean? = null)

@Serializable data class HarnessModel(val id: String, val name: String = "", val efforts: List<String> = emptyList(), val effort: String? = null)
@Serializable data class HarnessMode(val id: String, val name: String = "", val says: String? = null)
@Serializable data class Harness(
    val id: String, val name: String = "", val ready: Boolean = false, val why: String? = null, val models: List<HarnessModel> = emptyList(),
    val restingUntil: Long? = null, val modes: List<HarnessMode>? = null,
)
@Serializable data class HarnessList(val harnesses: List<Harness> = emptyList())
@Serializable data class SessionChange(val agentId: String? = null, val job: String? = null)

@Serializable data class LimitAccount(val id: String, val label: String = "", val left: Int = 0)
@Serializable data class LimitStop(val limited: Boolean = false, val resumeAt: Long? = null, val goingOnAt: Long? = null, val account: LimitAccount? = null)
@Serializable data class SpacePart(val name: String, val tokens: Long = 0)
@Serializable data class ChatSpace(val total: Long = 0, val max: Long? = null, val parts: List<SpacePart> = emptyList(), val estimated: Boolean = false)
@Serializable data class Draft(val agentId: String = "", val text: String = "")

@Serializable data class ChangedFile(
    val path: String, val status: String = "", val added: Int? = null, val removed: Int? = null, val diff: List<DiffLine>? = null,
    val why: String? = null, val truncated: Boolean? = null,
)
@Serializable data class Changes(val files: List<ChangedFile> = emptyList(), val truncated: Boolean? = null, val why: String? = null)
@Serializable data class WorkTask(val id: String, val title: String = "", val kind: String = "", val state: String = "", val doing: String? = null, val agentId: String? = null)
@Serializable data class TaskList(val tasks: List<WorkTask> = emptyList())
@Serializable data class Todo(val id: String, val text: String = "", val state: String = "")
@Serializable data class TodoList(val items: List<Todo> = emptyList())
@Serializable data class Artifact(val id: String, val name: String = "", val kind: String = "", val type: String? = null, val size: Long? = null, val at: Long? = null)
@Serializable data class ArtifactList(val artifacts: List<Artifact> = emptyList())
@Serializable data class ProjectFile(val name: String, val path: String = "", val kind: String = "", val size: Long = 0, val at: Long = 0, val changed: Boolean? = null)
@Serializable data class ProjectFiles(val path: String = "", val entries: List<ProjectFile> = emptyList(), val truncated: Boolean? = null)

@Serializable data class FeedItem(
    val id: String, val at: Long = 0, val kind: String = "", val title: String = "", val text: String? = null, val url: String? = null,
    val hasImage: Boolean = false, val agentId: String? = null, val project: String = "", val by: String = "", val saved: Boolean? = null,
)
@Serializable data class FeedPage(val items: List<FeedItem> = emptyList(), val next: String? = null)

@Serializable data class UsageDay(val date: String, val count: Int = 0)
@Serializable data class UsageModel(val name: String, val tool: String? = null, val tokens: Double = 0.0)
@Serializable data class UsageStats(
    val range: String = "", val sessions: Int = 0, val messages: Int = 0, val tokens: Double = 0.0, val activeDays: Int = 0,
    val streak: Int = 0, val longestStreak: Int = 0, val peakHour: Int? = null, val favorite: String? = null,
    val days: List<UsageDay> = emptyList(), val models: List<UsageModel> = emptyList(), val building: Boolean? = null,
)
@Serializable data class CodexAccount(val id: String, val label: String = "", val active: Boolean = false, val windows: List<LimitWindow> = emptyList(), val resumeAt: Long? = null)
@Serializable data class CodexAccounts(val accounts: List<CodexAccount> = emptyList())
@Serializable data class CloseResult(val ok: Boolean? = null, val closed: Boolean? = null)

@Serializable data class CleanKept(val why: String = "", val branch: String? = null)
@Serializable data class CleanMachine(val machine: String = "", val removed: Int = 0, val freed: Long? = null, val kept: List<CleanKept>? = null)
@Serializable data class CleanUp(val machines: List<CleanMachine> = emptyList())

@Serializable data class MemoryItem(val id: String, val kind: String = "", val body: String = "", val date: String? = null, val chat: String? = null)
@Serializable data class AlfredMemory(val paused: Boolean = false, val profile: String = "", val items: List<MemoryItem> = emptyList(), val pending: List<MemoryItem> = emptyList())
@Serializable data class VoiceDraft(val transcript: String = "", val kind: String = "", val agentId: String? = null, val text: String = "", val say: String? = null)

@Serializable data class Plugin(
    val id: String, val name: String = "", val summary: String? = null, val url: String? = null, val source: String? = null,
    val error: String? = null, val agents: List<String>? = null, val linked: Boolean? = null, val failed: Boolean? = null,
    val waiting: Boolean? = null, val needsKey: Boolean? = null,
)
@Serializable data class Plugins(val plugins: List<Plugin> = emptyList(), val skills: List<Plugin> = emptyList(), val agents: List<String> = emptyList(), val agy: Boolean? = null)
@Serializable data class FoundPlugin(val id: String, val name: String = "", val from: String = "", val url: String? = null)
@Serializable data class FoundPlugins(val found: List<FoundPlugin> = emptyList())
