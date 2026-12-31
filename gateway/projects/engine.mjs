// The "projects" screen: every project on the Mac, the Windows PC and in the cloud, starting a session in any
// of them, and moving one between them through the git remote. See README.md for the hook-up.
import fs from 'node:fs';
import { note } from '../struggles.mjs';
import os from 'node:os';
import path from 'node:path';
import { Failure } from '../errors.mjs';
import { isProxiedRequest } from '../telegram-session.mjs';
import { createBrowse } from './browse.mjs';
import { choiceFromTranscript, cwdFromTranscript } from './discover.mjs';
import { createGit, findCheckout, publicRemote, realPath, shortHash } from './git.mjs';
import { choicesByAgent } from './chat-defaults.mjs';
import { carry, choiceArgs, harnessOf, HARNESSES, pick, publicHarnesses } from './harnesses.mjs';
import { createJobs } from './jobs.mjs';
import { orcaAccounts } from './linked.mjs';
import { createLogins } from './logins.mjs';
import { forkSession, noteFork } from './fork.mjs';
import { accountEnv } from '../ways.mjs';
import { childEnv } from './cli.mjs';
import { createMachine, MIN_FREE } from './machine.mjs';
import { maskSecrets } from './scan.mjs';
import { createStore } from './store.mjs';
import { createAndroid } from '../android.mjs';
import { createShare } from '../share.mjs';

const SCAN_MS = 30_000;
export const CLOUD_NOTE = 'A cloud start may upload this repo\'s history, and the secret check only covers what Crew itself pushes.';
const NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };
// What a machine's command may take; the gateway's remote call must wait at least this long.
export const COMMAND_MS = { 'project-scan': 20_000, 'project-cleanup': 300_000, 'session-config': 30_000, 'session-start': 300_000, 'session-save': 300_000, 'session-open': 300_000 };

export function createProjects({
  dir, home = os.homedir(), env = process.env, machineName = () => 'Mac',
  sessions = async () => [], conversation = async () => [], pause, remotes, restingUntil, findMs = 6000, live, refresh,
  ...machineOptions
}) {
  const cwds = new Map();
  const cwdOf = (s) => {
    if (s.cwd) return s.cwd;
    if (s.file && !cwds.get(s.file)) cwds.set(s.file, cwdFromTranscript(s.file));
    return s.file ? cwds.get(s.file) : undefined;
  };
  // The hub may call this Mac by another name, so a session whose files are here counts as here.
  const isLocal = (s) => !s.machine || s.machine === machineName() ||
    (!!(s.cwd || s.file) && !(remotes?.list() || []).some((m) => m.name === s.machine));
  const idOf = (s) => s.sessionId || s.agentId;
  const allSessions = async () => (await sessions()) || [];
  const localSessions = async () => (await allSessions()).filter(isLocal).map((s) => ({
    id: idOf(s), cwd: cwdOf(s), at: s.at, title: s.title, state: s.state, tool: s.tool, model: s.model,
  }));

  const ownLogins = (resolveCli) => createLogins({ env, home, dir, resolveCli, orcaList: orcaAccounts({ env, resolveCli }) });
  const machine = createMachine({ home, env, dir, sessions: localSessions, ownLogins, live, ...machineOptions });
  const jobs = createJobs(path.join(dir, 'projects', 'jobs.json'));
  const last = createStore(path.join(dir, 'projects', 'last.json'), { max: 200 });

  // ---- machines and their scans, only while somebody looks ----

  const scans = new Map(); // machine name -> {at, promise}
  function scan(name, run) {
    let c = scans.get(name);
    if (!c || Date.now() - c.at >= SCAN_MS) {
      c = {
        at: Date.now(),
        promise: run().then(
          (r) => {
            if ((!r || r.looking) && scans.get(name) === c) scans.delete(name);
            return r;
          },
          () => {
            if (scans.get(name) === c) scans.delete(name);
            return null;
          },
        ),
      };
      scans.set(name, c);
    }
    return c.promise;
  }

  async function machines() {
    // `place` stays 'mac' for the server's own computer; `platform` says what it really is.
    const mac = { place: 'mac', name: machineName(), platform: process.platform === 'win32' ? 'windows' : 'mac', connected: true, run: (c, f, line) => machine.run(c, f, line) };
    const others = (remotes?.list() || []).map((m) => ({
      place: 'windows', name: m.name, platform: m.platform || 'windows', connected: m.connected,
      // A remote machine tells its steps only in its result, so they are added when it is done.
      run: async (command, fields, line = () => {}) => {
        const told = new Set();
        const tell = (l) => {
          const text = String(l?.text).slice(0, 200);
          if (told.size < 40 && !told.has(text)) told.add(text), line(text, l?.status === 'error' ? 'error' : 'ok');
        };
        // The last argument hears live steps, if the gateway passes them on; the result repeats them all.
        const r = await remotes.run(m.name, command, fields, COMMAND_MS[command], tell);
        for (const l of Array.isArray(r.lines) ? r.lines : []) tell(l);
        return r.result || r;
      },
    }));
    return Promise.all([mac, ...others].map(async (m) => ({ ...m, scan: m.connected ? await scan(m.name, () => m.run('project-scan', {})) : null })));
  }

  const projectId = (key) => shortHash(key, 16);

  async function picture() {
    const ms = await machines();
    const agents = await allSessions();
    const projects = new Map();
    for (const m of ms) {
      const mine = new Map(agents.filter((s) => (m.place === 'mac' ? isLocal(s) : s.machine === m.name)).map((s) => [idOf(s), s.agentId]));
      for (const r of Array.isArray(m.scan?.repos) ? m.scan.repos : []) {
        if (typeof r?.key !== 'string') continue;
        const id = projectId(r.key);
        let p = projects.get(id);
        if (!p) projects.set(id, (p = { id, key: r.key, name: String(r.name).slice(0, 60), remote: publicRemote(r.key), places: [], at: 0 }));
        if (p.places.some((x) => x.machine === m.name)) continue; // a second clone on one machine: the newest came first
        p.places.push({
          machine: m.name, branch: r.branch ?? null, ...(r.dirty === null ? {} : { dirty: r.dirty }), ahead: r.ahead || 0, behind: r.behind || 0,
          sessions: (r.sessions || []).map((s) => mine.get(s)).filter(Boolean),
          ...(r.worktrees?.count ? { worktrees: { count: Number(r.worktrees.count) || 0, bytes: Number(r.worktrees.bytes) || 0 } } : {}),
        });
        p.at = Math.max(p.at, r.at || 0);
      }
    }
    for (const job of jobs.all()) {
      const c = job.cloud;
      const p = c && projects.get(c.project);
      if (p && !p.places.some((x) => x.machine === 'cloud')) p.places.push({ machine: 'cloud', branch: c.branch, dirty: 0, ahead: 0, behind: 0, sessions: [] });
    }
    return { machines: ms, projects: [...projects.values()].sort((a, b) => b.at - a.at) };
  }

  async function list() {
    const { machines: ms, projects } = await picture();
    const looking = ms.some((m) => m.scan?.looking);
    return {
      machines: ms.map((m) => ({
        name: m.name, platform: m.platform, connected: m.connected,
        ...Object.fromEntries(['battery', 'cpu', 'mem', 'diskFree'].filter((k) => typeof m.scan?.[k] === 'number').map((k) => [k, m.scan[k]])),
      })),
      projects: projects.map(({ key, remote, ...p }) => ({ ...p, ...(remote ? { remote } : {}) })),
      ...(looking ? { looking: true } : {}),
    };
  }

  // ---- harnesses and where things can run ----

  async function harnessList(place = 'mac') {
    if (place === 'mac') return publicHarnesses(await machine.harnesses.all(), restingUntil);
    if (place === 'windows') {
      const w = (await machines()).find((m) => m.place === 'windows' && m.connected);
      return publicHarnesses(cleanHarnesses(w?.scan?.harnesses), restingUntil);
    }
    if (place !== 'cloud') throw new Failure(400, 'The place is mac, windows or cloud.');
    const mine = await machine.harnesses.all();
    const claude = mine.find((h) => h.id === 'claude');
    // The cloud picks its own model, so there is nothing to choose.
    return publicHarnesses([
      { id: 'claude', name: NAMES.claude, ready: !!claude?.ready, ...(claude?.ready ? {} : { why: claude?.why }), models: [] },
      { id: 'codex', name: NAMES.codex, ready: true, why: 'Opens the Codex page with your task copied.', models: [] },
    ], restingUntil);
  }

  /** What another machine says about its harnesses, checked before it is believed. */
  function cleanHarnesses(list) {
    return (Array.isArray(list) ? list : []).filter((h) => HARNESSES.some((x) => x.id === h?.id)).map((h) => ({
      id: h.id, name: NAMES[h.id], ready: h.ready === true, ...(h.why ? { why: String(h.why).slice(0, 120) } : {}),
      models: (Array.isArray(h.models) ? h.models : []).slice(0, 80).filter((m) => typeof m?.id === 'string' && /^(?!-)[A-Za-z0-9._:/\[\]-]{1,80}$/.test(m.id)).map((m) => {
        const efforts = (Array.isArray(m.efforts) ? m.efforts : []).filter((e) => typeof e === 'string' && /^[a-z]{2,16}$/.test(e)).slice(0, 12);
        return { id: m.id, name: String(m.name || m.id).slice(0, 60), efforts, ...(efforts.includes(m.effort) ? { effort: m.effort } : {}) };
      }),
    }));
  }

  async function places(project, ms) {
    const out = [];
    for (const place of ['mac', 'windows', 'cloud']) {
      // The cloud is reached from the Mac.
      const m = ms.find((x) => x.place === (place === 'cloud' ? 'mac' : place) && x.connected) || ms.find((x) => x.place === place);
      const no = (why) => out.push({ place, ok: false, why, agents: [] });
      if (!m) { no('No Windows PC is paired.'); continue; }
      if (!m.connected) { no(`${m.name} is offline.`); continue; }
      if (!m.scan) { no(`${m.name} did not answer.`); continue; }
      if (!project.places.some((p) => p.machine === m.name)) { no(`This repo is not on ${m.name}.`); continue; }
      if (typeof m.scan.diskFree === 'number' && m.scan.diskFree < (machineOptions.minFree ?? MIN_FREE)) { no(`Only ${(m.scan.diskFree / 1024 ** 3).toFixed(1)} GB free on ${m.name}. A new chat needs 1 GB.`); continue; }
      if (place === 'cloud' && !project.key.startsWith('github.com/')) { no('The cloud needs this repo on GitHub.'); continue; }
      const list = await harnessList(place);
      const agents = list.filter((h) => h.ready).map((h) => h.id);
      if (!agents.length) { no(list.find((h) => h.why)?.why || 'No harness is ready there.'); continue; }
      out.push({ place, ok: true, agents, ...(place === 'cloud' ? { note: CLOUD_NOTE, confirm: 'confirmCloud' } : {}) });
    }
    return out;
  }

  async function projectOf(id) {
    const p = await picture();
    const project = p.projects.find((x) => x.id === id);
    if (!project) throw new Failure(404, 'That project is not there any more.');
    return { project, machines: p.machines };
  }

  async function options(id) {
    const { project, machines: ms } = await projectOf(id);
    const saved = last.get(id);
    return { places: await places(project, ms), ...(saved ? { last: saved } : {}) };
  }

  // ---- start and move ----

  async function chosen(place, choice) {
    if (place === 'cloud') return {};
    const out = pick(await harnessList(place), choice);
    if (out.why) throw new Failure(409, out.why);
    return out;
  }

  const targetOf = (ms, place) => ms.find((m) => m.place === (place === 'cloud' ? 'mac' : place) && m.connected);

  /** The agent that the start made, once the gateway sees it. */
  async function findAgent(result, requestId) {
    const where = machine.started(requestId)?.dir;
    // A session the tool already named is waited for longer: it is there, the list only has to see it.
    const patience = result.sessionId ? 3 * findMs : findMs;
    for (let waited = 0; ; waited += 500) {
      await refresh?.();
      const hit = (await allSessions()).find((s) => result.sessionId
        ? s.sessionId === result.sessionId
        : where && cwdOf(s) && realPath(cwdOf(s)) === realPath(where));
      if (hit) return hit.agentId;
      if (waited >= patience) return undefined;
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  async function finish(job, result, requestId, projectKey, title = 'Cloud chat') {
    if (result.via === 'cloud') {
      job.open = result.url;
      job.copy = result.copy;
      job.cloud = { project: projectId(projectKey), branch: result.branch, name: String(projectKey).split(/[\\/]/).pop().slice(0, 60), title: title.replace(/\s+/g, ' ').slice(0, 80), at: Date.now() };
    } else job.agentId = await findAgent(result, requestId);
  }

  async function start(body = {}) {
    const { id, place, harness, model, effort, task, requestId, confirmCloud } = body;
    if (!['mac', 'windows', 'cloud'].includes(place)) throw new Failure(400, 'The place is mac, windows or cloud.');
    if (typeof task !== 'string' || !task.trim() || task.length > 4000) throw new Failure(400, 'Say what to do, in at most 4000 characters.');
    if (place === 'cloud' && confirmCloud !== true) throw new Failure(409, `${CLOUD_NOTE} Confirm it to go on.`);
    const { account, mode, confirmFull } = body;
    if (!id) {
      if (place !== 'mac') throw new Failure(409, 'A chat without a project starts on this computer.');
      machine.checkMode(harness, mode, confirmFull);
      const what = { kind: 'standalone', place, harness, model, effort, task, account, mode, folder: body.folder };
      const job = jobs.post(requestId, what, async ({ step, job }) => {
        let folder = path.join(dir, 'loose-chats');
        if (body.folder !== undefined) {
          if (typeof body.folder !== 'string' || !path.isAbsolute(body.folder) || body.folder.length > 2000) throw new Failure(400, 'Choose a folder on this computer.');
          try { folder = fs.realpathSync(body.folder); } catch { throw new Failure(404, 'That folder is no longer there.'); }
          const homePath = fs.realpathSync(home);
          if (folder === homePath || homePath.startsWith(folder + path.sep)) throw new Failure(403, 'Choose a more specific folder.');
        } else fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        const stat = fs.lstatSync(folder);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Failure(409, 'The chat folder is not a safe directory.');
        const result = await step('start', 'Starting the chat', () => machine.startHere(folder, {
          harness, model, effort, account, task, requestId, mode, title: task.trim().slice(0, 80),
        }));
        job.agentId = await findAgent(result, requestId);
        scans.clear();
      });
      return { job: job.id };
    }
    if (place !== 'cloud') machine.checkMode(harness, mode, confirmFull);
    const takes = place === 'mac' && (harness === 'codex' || harness === 'claude');
    if (account !== undefined && !takes) throw new Failure(400, 'Choose Codex or Claude on the Mac to use an account.');
    // An account fixed for this project wins over `auto`.
    const use = account ?? (takes ? machine.logins.fixed(harness, { project: id }) ?? undefined : undefined);
    const what = { kind: 'start', id, place, harness, model, effort, task, account, mode };
    if (takes && !jobs.replay(requestId, what)) await machine.accounts.check(use, harness);
    const job = jobs.post(requestId, what, async ({ line, step, job }) => {
      const found = await step('check', 'Checking', async () => {
        const { project, machines: ms } = await projectOf(id);
        const spot = (await places(project, ms)).find((p) => p.place === place);
        if (!spot.ok) throw new Failure(409, spot.why);
        if (!spot.agents.includes(harness)) throw new Failure(409, `${NAMES[harness] || 'That harness'} is not ready there.`);
        return { repo: project.key, choice: await chosen(place, { harness, model, effort }) };
      });
      const target = targetOf(await machines(), place);
      if (!target) throw new Failure(502, 'That machine is offline.');
      const result = await step('start', `Starting ${NAMES[harness]} on ${place === 'cloud' ? 'the cloud' : target.name}`, () =>
        target.run('session-start', {
          repo: found.repo, harness, ...found.choice, task, requestId, ...(use ? { account: use } : {}), ...(place === 'mac' ? { project: id } : {}),
          ...(mode && place !== 'cloud' ? { mode, ...(confirmFull ? { confirmFull: true } : {}) } : {}), ...(place === 'cloud' ? { cloud: true } : {}),
        }, line));
      await finish(job, result, requestId, found.repo, task);
      last.set(id, { place, harness, ...found.choice });
      scans.clear();
    });
    return { job: job.id };
  }

  /** Starts a Codex turn words can still be put into (codexturns.mjs), on the chat's own account, mode and model. */
  const codexTurn = async (sessionId, go) => {
    const { model, effort } = machine.chosenFor(sessionId);
    const began = await machine.within('codex', sessionId, (account) => go({ mode: machine.modeFor(sessionId), model, effort, account }));
    if (began) machine.resumeArgs(sessionId, 'Codex'); // taken, so a "this message" choice is now used up
    return began;
  };

  /** The main checkout of a project on this Mac, for what a new chat there would see. */
  const folderOfProject = async (id) => machine.folderByKey((await projectOf(id)).project.key);

  /** POST /v1/chat/fork, as a job like a start: the new chat's agent id is in it when done. */
  async function fork({ agent, messageId, requestId } = {}) {
    const src = await source(agent);
    const harness = harnessOf(src.tool);
    if (!isLocal(src) || !/^(claude|codex)$/.test(harness || '') || !src.file) throw new Failure(409, 'This chat cannot be forked.');
    if (messageId !== undefined && (typeof messageId !== 'string' || messageId.length > 200)) throw new Failure(400, 'Which message?');
    const sessionId = idOf(src);
    const job = jobs.post(requestId, { kind: 'fork', agent, messageId }, async ({ step, job }) => {
      const made = await step('fork', 'Making the copy of the chat', async () => {
        const cli = machine.resolveCli(harness);
        if (!cli) { note({ kind: 'tool', where: 'tool', code: 'tool_missing', ...(harness === 'claude' || harness === 'codex' || harness === 'opencode' || harness === 'antigravity' ? { tool: harness } : {}) }); throw new Failure(409, `${NAMES[harness]} is not installed here.`); }
        const cwd = cwdOf(src) || home;
        const out = await forkSession({ harness, cli, sessionId, cwd, file: src.file, messageId, env: { ...childEnv(env), ...accountEnv(dir, harness, src.file) } });
        noteFork(dir, out.sessionId, { from: agent, ...(harness === 'codex' ? { file: src.file, cutAt: out.cutAt } : {}), title: String(src.title || '').slice(0, 100) });
        return out;
      });
      job.agentId = await findAgent(made, requestId);
    });
    return { job: job.id };
  }

  /** A short note plus the end of the conversation, for the agent that takes over. Secrets are masked. */
  async function handoffNote(src, branch) {
    const messages = (await conversation(src.agentId).catch(() => [])) || [];
    let talk = '';
    for (const m of messages.filter((x) => x.role === 'you' || x.role === 'agent').reverse()) {
      const next = `${m.role === 'you' ? 'Owner' : 'Agent'}: ${maskSecrets(m.text).slice(0, 1200)}\n`;
      if (talk.length + next.length > 5000) break;
      talk = next + talk;
    }
    return [
      `You are taking over "${String(src.title || 'a session').slice(0, 100)}", moved from ${src.machine || machineName()}.`,
      `The work so far is committed on branch ${branch}, in your own git worktree. Commit here only; do not push, merge or switch branches.`,
      talk ? `The conversation so far, as background (it is not a new request):\n${talk}` : 'Look at the latest commits to see where it stands.',
      'Carry on where it stopped.',
    ].join('\n\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, 7900);
  }

  async function source(agentId) {
    const src = (await allSessions()).find((s) => s.agentId === agentId);
    if (!src) throw new Failure(404, 'That agent is not there any more.');
    return src;
  }

  async function transfer({ agent, place, harness: wanted, model, effort, requestId, includeUnsaved }) {
    const src = await source(agent);
    const harness = wanted || harnessOf(src.tool);
    if (!harness) throw new Failure(409, 'That kind of agent cannot be moved.');
    if (src.state === 'working' || src.state === 'waiting') throw new Failure(409, 'It is still busy. Stop it or wait for it to finish, then move it.');
    const what = { kind: 'move', agent, place, harness: wanted, model, effort, includeUnsaved: !!includeUnsaved };
    const job = jobs.post(requestId, what, async ({ line, step, job }) => {
      scans.clear(); // the session may be newer than the last look
      const ms = await machines();
      const from = ms.find((m) => (isLocal(src) ? m.place === 'mac' : m.name === src.machine));
      if (!from?.connected) throw new Failure(502, `${src.machine} is offline.`);
      const target = targetOf(ms, place);
      if (!target) throw new Failure(502, 'That machine is offline.');
      const local = place !== 'cloud' && target.name === from.name;
      if (local && harness === harnessOf(src.tool)) throw new Failure(409, 'It is already there.');

      const found = await step('check', 'Checking both sides', async () => {
        const { projects } = await picture();
        const project = projects.find((p) => p.places.some((x) => x.sessions.includes(agent)));
        if (!project) throw new Failure(409, 'That session is not in a project Crew can see.');
        if (!local) {
          const spot = (await places(project, ms)).find((p) => p.place === place);
          if (!spot.ok) throw new Failure(409, spot.why);
          if (!spot.agents.includes(harness)) throw new Failure(409, `${NAMES[harness]} is not ready there.`);
        }
        return { key: project.key, choice: await chosen(place, { harness, model, effort }) };
      });
      const saved = await step('save', local ? 'Saving the work' : 'Saving and pushing the work', () =>
        from.run('session-save', {
          session: idOf(src), requestId, title: String(src.title || '').slice(0, 200),
          ...(includeUnsaved ? { includeUnsaved: true } : {}), ...(local ? { local: true } : {}),
        }, line));
      // The same harness keeps its model and effort, unless the request says otherwise. The cloud has its own.
      let keep = found.choice;
      if (place !== 'cloud' && harness === harnessOf(src.tool)) {
        const seen = { ...(src.file ? choiceFromTranscript(src.file) : {}), ...(src.model ? { model: src.model } : {}) };
        const kept = carry(await harnessList(place), harness, {
          model: model ?? saved.model ?? seen.model, effort: effort ?? saved.effort ?? seen.effort,
        });
        for (const what of kept.missing) line(`${target.name} does not offer that ${what}; using its default`);
        const { missing, ...rest } = kept;
        keep = { ...rest, ...found.choice };
      }
      const result = await step('open', `Opening it ${place === 'cloud' ? 'in the cloud' : `on ${target.name}`}`, async () =>
        target.run('session-open', {
          repo: saved.repo, branch: saved.branch, head: saved.head, harness, ...keep,
          note: await handoffNote(src, saved.branch), requestId, ...(place === 'mac' ? { project: projectId(found.key) } : {}), ...(place === 'cloud' ? { cloud: true } : {}), ...(local ? { local: true } : {}),
        }, line));
      await finish(job, result, requestId, found.key, String(src.title || 'Cloud chat'));
      // Only runs the gateway started can be paused; any other is finished or quiet, and stays as it is.
      const paused = pause ? await pause(agent).then(() => true, () => false) : false;
      line(paused ? 'The old session is paused, not deleted' : 'The old session is left as it was');
      scans.clear();
    }, { group: `move:${agent}` });
    return { job: job.id };
  }

  const move = (body = {}) => {
    const { agent, place, requestId, includeUnsaved, confirmCloud } = body;
    if (!['mac', 'windows', 'cloud'].includes(place)) throw new Failure(400, 'The place is mac, windows or cloud.');
    if (place === 'cloud' && confirmCloud !== true) throw new Failure(409, `${CLOUD_NOTE} Confirm it to go on.`);
    return transfer({ agent, place, requestId, includeUnsaved });
  };

  // ---- model and effort of a running session ----

  const configOf = (agentId) => {
    const found = agentKeys.get(agentId);
    return found ? machine.chosenFor(found) : {};
  };
  const agentKeys = new Map(); // agent id -> this Mac's session id, for the ones with a choice

  /**
   * POST /v1/session/config. Same harness: kept, and applied when the session is next resumed (send).
   * Another harness: a handoff to a new session on the same machine, under the same git rules.
   */
  async function setSessionConfig({ agent, harness, model, effort, mode, confirmFull, scope = 'chat', requestId, includeUnsaved } = {}) {
    if (!['message', 'chat', 'project'].includes(scope)) throw new Failure(400, 'The scope is message, chat or project.');
    const src = await source(agent);
    const current = harnessOf(src.tool);
    const local = isLocal(src);
    const place = local ? 'mac' : 'windows';
    if (harness === 'api') throw new Failure(409, 'The api harness is only for Chief, not for coding sessions.');
    if (harness !== undefined && harness !== current) {
      if (!HARNESSES.some((h) => h.id === harness)) throw new Failure(400, 'There is no such harness.');
      if (scope === 'message') throw new Failure(409, 'Another harness means a new session, not just one message.');
      await chosen(place, { harness, model, effort });
      const id = requestId || `cfg-${shortHash(JSON.stringify([agent, harness, model, effort, src.at]), 24)}`;
      const { job } = await transfer({ agent, place, harness, model, effort, requestId: id, includeUnsaved });
      const done = await jobs.settled(job);
      if (done.state !== 'done') throw new Failure(409, done.error || 'The handoff did not finish.');
      return { ok: true, ...(done.agentId ? { agentId: done.agentId } : {}) };
    }
    if (!current) throw new Failure(409, 'That kind of agent has no model to choose.');
    // On this Mac, only a session that is resumed through its CLI can take the flags. A PC's helper always does that.
    if (local && !src.resumeFlags) throw new Failure(409, 'This session cannot change model from here. Change it where it runs.');
    const fields = {
      session: idOf(src), scope, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }),
      ...(mode === undefined ? {} : { mode, ...(confirmFull === true ? { confirmFull: true } : {}) }),
    };
    let choice;
    if (local) {
      choice = await machine.run('session-config', fields);
      agentKeys.set(agent, idOf(src));
    } else {
      const pc = (await machines()).find((m) => m.name === src.machine && m.connected);
      if (!pc) throw new Failure(502, `${src.machine} is offline.`);
      choice = await pc.run('session-config', fields);
    }
    if (scope === 'project') {
      const project = (await picture()).projects.find((p) => p.places.some((x) => x.sessions.includes(agent)));
      const { harness: _, mode: _never, ...rest } = choice; // a permission is never the default for new chats
      if (project) last.set(project.id, { place, harness: current, ...rest });
    }
    return { ok: true };
  }

  /**
   * For the gateway's send. When a model or effort was chosen for this session, the message is sent here,
   * through the CLI with those flags, and true comes back. Otherwise false: send it the usual way.
   */
  async function send({ sessionId, tool, cwd, text, files = [] }) {
    const harness = harnessOf(tool);
    if (harness !== 'claude' && harness !== 'codex' && harness !== 'opencode') return false;
    const mode = machine.modeFor(sessionId);
    // Phone Deck can pass neither a model, a mode nor a file, so those are resumed here.
    // With a plugin connected every follow-up starts here, so it gets the plugin server too.
    const plugged = fs.existsSync(path.join(dir, 'plugins.json'));
    if (!plugged && !machine.chosenFor(sessionId).model && !mode && !files.length && harness !== 'opencode' && !machine.accountFor(harness, sessionId)) return false;
    const before = machine.chosenFor(sessionId);
    await machine.resume({ harness, sessionId, cwd: cwd || home, text, choice: choiceArgs(harness, before), mode, files });
    machine.resumeArgs(sessionId, tool); // taken, so a "this message" choice is now used up
    return true;
  }

  /** For gateway/actions: a chat that has an account of Crew's may only be continued through `send`. */
  const accountOf = ({ sessionId, tool }) => machine.accountFor(harnessOf(tool), sessionId)?.account;

  /** The mode and model a living chat (phonechats.mjs) is started with. */
  const flagsOf = (sessionId) => ({ mode: machine.modeFor(sessionId), choice: choiceArgs('claude', machine.chosenFor(sessionId)) });

  /** Flags for a resume done elsewhere, by this Mac's session id. */
  const resumeArgs = (sessionId, tool) => machine.resumeArgs(sessionId, tool);

  async function cleanup({ id, machine: name } = {}) {
    scans.clear();
    const { project, machines: ms } = await projectOf(id);
    const out = [];
    for (const m of ms) {
      if (!m.connected || (name && m.name !== name) || !project.places.some((p) => p.machine === m.name)) continue;
      const r = await m.run('project-cleanup', { repo: project.key });
      out.push({ machine: m.name, removed: r.removed, freed: r.freed, kept: r.kept });
    }
    scans.clear();
    return { machines: out };
  }

  // The two clicks: an Android app built from the kit, and the owner's own "Share to my GitHub".
  const android = createAndroid({ dir, home, env, start: (folder, choice) => machine.startHere(folder, choice), git: createGit({ env }),
    sessions: async () => (await allSessions()).filter(isLocal).map((s) => ({ id: idOf(s), cwd: cwdOf(s), agent: s.agentId })) });
  const share = createShare({ env, git: createGit({ env }), folderOf: async (q) => (q.android ? android.folder() : folderOfProject(q.project)) });

  const browse = createBrowse({ folderOf: machine.folderOf, git: createGit({ env }), home });

  function noPage(req) {
    if (req.headers.origin) throw new Failure(403, 'Not from a web page.');
  }

  function onThisMac(req) {
    if (req.tgSession || isProxiedRequest(req) || !/^(::1|(::ffff:)?127\.0\.0\.1)$/.test(req.socket.remoteAddress || '') || req.headers.origin) throw new Failure(403, 'Do this in Crew on the Mac.');
  }

  // The UI knows the public agent ID. Stored chat choices use the session ID.
  async function accountStatus(refresh = false) {
    const status = machine.logins.status({ refresh });
    const chats = status.defaults?.chats;
    if (!chats || !Object.keys(chats).length) return status;
    const byAgent = choicesByAgent(chats, (await allSessions()).filter(isLocal), harnessOf);
    return { ...status, defaults: { ...status.defaults, byAgent } };
  }

  /** POST /v1/logins. Every answer is the same list as GET, so an app has one thing to read. */
  async function changeLogins(body = {}) {
    const { logins } = machine;
    let { id } = body;
    if (body.do === 'add') id = await logins.add({ ...body, device: body.device === true });
    else if (body.do === 'cancel') await logins.cancel(id);
    else if (body.do === 'confirm') await logins.confirm(id);
    else if (body.do === 'rename') logins.rename(id, body);
    else if (body.do === 'hide' || body.do === 'show') logins.hide(id, body.do === 'hide');
    else if (body.do === 'remove') await logins.remove(id, body.confirm);
    else if (body.do === 'refresh') await logins.refresh(true);
    else if (body.do === 'default') {
      const chat = body.chat === undefined ? undefined : idOf(await source(body.chat));
      logins.setDefault({ tool: body.tool, account: body.clear === true ? null : body.account, project: body.project, chat, useAll: body.useAll });
    } else throw new Failure(400, 'Say add, confirm, cancel, rename, default, refresh or remove.');
    return { ...await accountStatus(), ...(body.do === 'add' ? { id } : {}) };
  }

  const api = {
    accounts: machine.accounts.list,
    withAccount: machine.accounts.launch,
    runs: () => machine.runs.list(),
    list,
    options,
    // This Mac's list never waits for the tools to be asked (each is a CLI call): the last list, or looking.
    harnesses: async (place) => {
      if ((place || 'mac') !== 'mac') return { harnesses: await harnessList(place) };
      const { list, looking } = machine.harnesses.peek();
      return { harnesses: publicHarnesses(list, restingUntil), ...(looking ? { looking: true } : {}) };
    },
    start,
    move,
    job: (query) => jobs.get(query),
    setSessionConfig,
    send,
    accountOf,
    resumeArgs,
    flagsOf,
    fork,
    folderOfProject,
    loginStatus: async () => machine.logins.status(),
    pinAccount: async (tool, account, chat) => machine.logins.setDefault({ tool, account, chat }),
    codexTurn: async (sessionId, go) => codexTurn(sessionId, go),
    busy: async (sessionId) => machine.busy(sessionId),
    configOf,
    cleanup,
    settled: jobs.settled,
    /** For server.mjs: give it its own body reader and wait parser. */
    routes: ({ json, seconds }) => ({
      'GET /v1/harnesses': (req, q) => api.harnesses(q.get('place')),
      // The picker's older list is Codex only; /v1/logins has both.
      'GET /v1/accounts': async () => {
        const r = await machine.accounts.list();
        return { ...r, accounts: r.accounts.filter((a) => a.tool === 'codex') };
      },
      'GET /v1/logins': async (req, q) => {
        await machine.logins.sync();
        if (q?.get('refresh') === '1') await machine.logins.refresh(true);
        return accountStatus();
      },
      'POST /v1/logins': async (req) => changeLogins(await json(req)),
      // Accounts out of Orca's folder: the owner's click in the app on this Mac, nothing else.
      'GET /v1/logins/adopt': (req) => (onThisMac(req), machine.logins.adoption.plan()),
      'POST /v1/logins/adopt': async (req) => (onThisMac(req), machine.logins.adoption.move(await json(req))),
      'GET /v1/android': (req) => (noPage(req), android.status()),
      'POST /v1/android': async (req) => (noPage(req), android.start(await json(req))),
      // Pushing is the owner's click in the app on this Mac and nothing else: no agent route leads here.
      'POST /v1/share': async (req) => (onThisMac(req), share.act(await json(req))),
      'GET /v1/projects': () => list(),
      'GET /v1/files': (req, q) => browse.list({ project: q.get('project'), path: q.get('path') || '', hidden: q.get('hidden') === '1' }),
      'GET /v1/file': (req, q) => browse.read({ project: q.get('project'), path: q.get('path') || '' }),
      'GET /v1/projects/options': (req, q) => options(q.get('id')),
      'POST /v1/projects/start': async (req) => { const body = await json(req); if (body.folder !== undefined) onThisMac(req); return start(body); },
      'POST /v1/chat/fork': async (req) => fork(await json(req)),
      'POST /v1/projects/move': async (req) => move(await json(req)),
      'POST /v1/projects/cleanup': async (req) => cleanup(await json(req)),
      'GET /v1/jobs': (req, q, signal) => jobs.get({ id: q.get('id'), since: q.get('since'), wait: seconds(q), signal }),
      'POST /v1/session/config': async (req) => setSessionConfig(await json(req)),
    }),
  };
  return api;
}
