// Voice, brief and handoff. The brain's answers are checked, and everything but transcription has a plain fallback.
// Nothing here sends: it only returns drafts for the person to confirm.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { cut, oneLine } from './text.mjs';
import { MAX_TEXT, openOnMac } from './actions.mjs';

const KINDS = new Set(['send', 'brief', 'unknown']);
const ASKS_FOR_BRIEF = /^(brief( me)?|status|catch me up|what'?s (up|happening|going on))\b[\s?.!]*$/i;
// Spoken yes/no must never land on whichever agent happens to be open.
const APPROVAL_TALK = /\b(allow|approved?|accept|deny|denied|reject|decline|confirm)\b|^\W*(yes|yeah|yep|no|nope|ok|okay|sure|go ahead|do it)(\W+(please|do it|go ahead))?\W*$/i;
const HANDOFF_TIMEOUT = 30_000;
const short = (a) => ({ name: cut(a.title, 60), project: a.project, state: a.state });

/** The lead at the top of an agent's team (itself, if it is one). */
export function leadOf(agent, byId) {
  for (let hops = 0; agent?.parentId && byId.has(agent.parentId) && hops < 20; hops++) agent = byId.get(agent.parentId);
  return agent;
}

export function plainBrief(snapshot) {
  const { approvals } = snapshot;
  const agents = snapshot.agents.filter((a) => !a.pinned);
  const teams = agents.filter((a) => !a.parentId && a.team && (a.state === 'working' || a.team.working + a.team.waiting + a.team.failed)).length;
  const working = agents.filter((a) => a.state === 'working').length;
  const need = agents.filter((a) => a.state === 'waiting').length + approvals.filter((a) => !a.agentId).length +
    (snapshot.hands || []).filter((h) => !h.agentId).length;
  const failed = [...new Set(agents.filter((a) => a.state === 'failed').map((a) => a.project))];
  const parts = [];
  if (teams) parts.push(`${teams} team${teams === 1 ? '' : 's'}`);
  if (working) parts.push(`${working} working`);
  if (need) parts.push(`${need} need${need === 1 ? 's' : ''} you`);
  if (failed.length === 1) parts.push(`${cut(failed[0], 30)} failed`);
  else if (failed.length) parts.push(`${failed.length} projects failed`);
  if (parts.length) return `${parts.join(', ')}.`;
  const done = agents.filter((a) => a.state === 'done').length;
  if (done) return `All quiet, ${done} done.`;
  return agents.length ? `All quiet, ${agents.length} idle.` : 'No agents right now.';
}

/** Names the speech model should know. It copies the style of what it is given, so whole titles, and
 * above all titles cut off with "…", end up as punctuation in the person's words. */
export function speechHints(agents) {
  const name = (t) => String(t ?? '').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim();
  const short = (t) => t && t.length <= 30 && t.split(' ').length <= 3;
  return [...new Set(agents.flatMap((a) => [name(a.project), name(a.title)]).filter(short))].slice(0, 40);
}

export function createThinking({ state, actions, chat, brain, tidy, tmpDir = os.tmpdir(), handoffTimeout = HANDOFF_TIMEOUT }) {
  let cached = null; // the last LLM brief, so an unchanged picture is not re-thought

  async function brief() {
    const snapshot = await state.current();
    if (cached?.rev === snapshot.rev) return cached.brief;
    try {
      const r = await brain.call('brief', {
        agents: snapshot.agents.filter((a) => !a.parentId && !a.pinned).slice(0, 30)
          .map((a) => ({ ...short(a), doing: cut(a.doing, 120), ...(a.team ? { team: a.team } : {}) })),
      }, { spawn: false });
      const text = typeof r.text === 'string' ? oneLine(r.text) : '';
      if (!text || text.length > 200 || text.split(' ').length > 25) throw new Failure(502, 'junk');
      cached = { rev: snapshot.rev, brief: { text: tidy(text), at: Date.now() } };
      return cached.brief;
    } catch {
      return { text: plainBrief(snapshot), at: Date.now() };
    }
  }

  async function transcribe(audio, hints) {
    const dir = await fs.promises.mkdtemp(path.join(tmpDir, 'crew-voice-'));
    const file = path.join(dir, 'voice.m4a');
    try {
      await fs.promises.writeFile(file, audio, { mode: 0o600, flag: 'wx' });
      const r = await brain.call('transcribe', { path: file, hints });
      if (typeof r.text !== 'string') throw new Failure(502, 'The Mac could not make out any words.');
      const extra = {};
      if (typeof r.raw === 'string') extra.raw = cut(r.raw.trim(), MAX_TEXT);
      if (typeof r.engine === 'string') extra.engine = cut(r.engine, 20);
      return { text: cut(r.text.trim(), MAX_TEXT), extra };
    } catch (e) {
      if (e.status === 503) throw new Failure(503, 'Voice needs the brain on the Mac, and it is not running.');
      throw e;
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }

  async function voice(audio, selected) {
    const snapshot = await state.current();
    const byId = new Map(snapshot.agents.map((a) => [a.id, a]));
    // Only agents that can be messaged are offered; a worker's name leads to its lead.
    const known = new Map(snapshot.agents.filter((a) => a.canSend).map((a) => [a.id, a]));
    const target = (a) => known.get(leadOf(a, byId)?.id);
    selected = target(byId.get(selected))?.id;
    const offered = [
      ...[...known.values()].slice(0, 40).map((a) => ({ id: a.id, kind: a.kind, ...short(a) })),
      ...snapshot.agents.filter((a) => a.parentId && target(a)).slice(0, 40)
        .map((a) => ({ ...short(a), id: target(a).id, kind: a.kind })),
    ];
    const hints = speechHints(snapshot.agents);
    const { text: transcript, extra } = await transcribe(audio, hints);
    const draft = await draftFor(transcript, snapshot, byId, known, offered, selected);
    return { ...draft, ...extra };
  }

  async function draftFor(transcript, snapshot, byId, known, offered, selected) {
    if (!transcript) return { transcript: '', kind: 'unknown', text: '', say: 'I did not catch that.' };
    actions.heard(transcript);

    let route = null;
    let silent = false; // off, crashed or timed out, as opposed to answering
    try {
      const r = await brain.call('route', {
        text: transcript,
        ...(selected ? { selected } : {}),
        agents: offered,
      });
      if (KINDS.has(r.kind)) {
        route = {
          kind: r.kind,
          agentId: known.has(r.agentId) ? r.agentId : undefined,
          text: typeof r.text === 'string' && r.text.trim() ? cut(r.text.trim(), MAX_TEXT) : transcript,
        };
      }
    } catch (e) {
      silent = e.status === 503 || e.status === 504;
    }
    if (!route && ASKS_FOR_BRIEF.test(transcript)) route = { kind: 'brief', text: transcript };
    // Without the brain, the agent the person has open is the best guess. With it, its "not sure" stands.
    if (!route && silent && selected && !APPROVAL_TALK.test(transcript)) route = { kind: 'send', agentId: selected, text: transcript };
    route ??= { kind: 'unknown', text: transcript };

    if (route.kind === 'brief') {
      const { text } = await brief();
      return { transcript, kind: 'brief', text: route.text, say: text };
    }
    const to = route.agentId && known.get(route.agentId);
    if (route.kind === 'send') actions.heard(route.text);
    if (route.kind === 'send' && to) return { transcript, ...route, say: cut(`Draft for ${to.project}.`, 80) };
    return { transcript, kind: 'unknown', text: transcript, say: 'Who is that for?' };
  }

  async function handoff({ from, to, note }) {
    const source = await actions.findAgent(from);
    if ((await actions.findAgent(to)).openOnMac) throw openOnMac();
    if (note !== undefined && typeof note !== 'string') throw new Failure(400, 'The note must be text.');
    note = cut(String(note ?? '').trim(), 1000);
    const last = (await chat.messages(from, 30)).filter((m) => m.role === 'agent').pop();
    if (!last) throw new Failure(409, 'That agent has not said anything to hand off yet.');
    const fromName = actions.title(source);
    let text;
    try {
      const r = await brain.call('handoff', { fromName, message: last.text, ...(note ? { note } : {}) }, { timeout: handoffTimeout, spawn: false });
      if (typeof r.text === 'string' && r.text.trim()) text = tidy(r.text.trim());
    } catch {}
    text ??= `${note ? `${note}\n\n` : ''}From ${fromName}:\n${last.text}`;
    actions.handed(cut(text, MAX_TEXT));
    return { agentId: to, text: cut(text, MAX_TEXT) };
  }

  return { brief, voice, handoff };
}
