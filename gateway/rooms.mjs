// Rooms in the gateway: the engine lives in ../rooms, and this file gives it the real projects, places,
// limits, accounts and health. Nothing of it is loaded until a room is asked for (or one already exists).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { note } from './struggles.mjs';

const ROOM = /^[a-f0-9]{10}$/;
const PATH = /^\/v1\/rooms\/([a-f0-9]{10})(?:\/(say|idea|control|card|check|file|plan|go))?$/;
const PAGE_ONLY = 'Codex on the Windows PC cannot be followed yet, so a room cannot use it there.';

/** What `gh` says about a repo: true only for PRIVATE, null when it cannot tell. */
export function ghPrivate(env) {
  return (repo) => new Promise((resolve) => {
    const [host, owner, name] = repo.split('/');
    if (host !== 'github.com' || !owner || !name) return resolve(null);
    execFile('gh', ['repo', 'view', `${owner}/${name}`, '--json', 'visibility', '-q', '.visibility'], { env, timeout: 15_000 }, (error, out) =>
      resolve(error ? null : String(out).trim() === 'PRIVATE')); // internal repos reach a whole company
  });
}

/** Projects on this Mac by the id the projects screen uses, with their folder (which never leaves the Mac). */
async function projectLookup({ home, env }) {
  const [{ createDiscovery }, { createGit, shortHash }, { createOrcaCli, defaultResolver }] = await Promise.all([
    import('./projects/discover.mjs'), import('./projects/git.mjs'), import('./projects/cli.mjs'),
  ]);
  const orca = createOrcaCli({ env, resolveCli: defaultResolver({ env, home }) });
  const discovery = createDiscovery({ home, git: createGit({ env }), extraFolders: () => orca.repos() });
  return async (id) => {
    const found = (await discovery.find()).filter((r) => shortHash(r.key, 16) === id).sort((a, b) => a.main.localeCompare(b.main))[0];
    return found ? { name: found.name, path: found.main, key: found.key } : null;
  };
}

/** `places` for the engine, over the projects engine, the remotes and the Claude cloud start. */
export function createPlaces({ projects, remotes, findProject, visibility, commandMs = 300_000 }) {
  const working = new Set(); // sessions seen busy, so a later "idle" means finished
  const windows = () => (remotes?.list() || []).find((m) => m.connected);

  return {
    async list(projectId) {
      const out = (await projects?.options(projectId))?.places || [];
      return out.filter((p) => p.place !== 'mac').map((p) => (p.place !== 'windows' ? p
        : { ...p, agents: (p.agents || []).filter((a) => a === 'claude'), ...(p.agents?.includes('codex') ? { notes: { codex: PAGE_ONLY } } : {}) }));
    },
    async remote(projectId) {
      const p = await findProject(projectId);
      if (!p?.key || p.key.startsWith('local:')) return null;
      return { repo: p.key, private: await visibility(p.key) };
    },
    async start({ requestId, place, projectId, repo, named, branch, head, harness, model, effort, note }) {
      // A cloud agent pushes by itself, which nothing here can check.
      if (place !== 'windows') return { manual: true, note: 'Cloud agents are off until Crew can check what they push.' };
      const fields = { repo, branch, head, harness, ...(model ? { model } : {}), ...(effort ? { effort } : {}), note, requestId };
      try {
        const pc = windows();
        if (!pc) throw new Failure(502, 'No Windows PC is connected.');
        const r = await remotes.run(pc.name, 'session-open', { ...fields, mode: 'edits' }, commandMs);
        const got = r.result || r;
        if (got.branch !== branch) return { manual: true, note: 'That branch name is taken on the PC.' };
        if (!got.sessionId) return { manual: true, note: 'The PC started it in a way that cannot be followed.' };
        // What was agreed, kept with the task: the save is held to it.
        return { ref: { place, branch, requestId, machine: pc.name, session: got.sessionId, projectId, repo, named: !!named, base: head } };
      } catch (e) {
        // A clear "no" is told to the owner; anything unsure is tried again with the same requestId.
        if (e.status === 409 && !e.ambiguous) return { manual: true, note: e.message };
        throw e;
      }
    },
    async check(ref) {
      const pc = (remotes?.list() || []).find((m) => m.name === ref.machine);
      if (!pc?.connected) throw new Failure(502, `${ref.machine} is offline.`);
      const s = pc.sessions.find((x) => x.id === ref.session);
      if (s?.state === 'failed') return { state: 'failed', why: 'the agent on the PC failed' };
      if (s?.state === 'working') working.add(ref.session);
      if (!s || !(s.state === 'done' || (s.state === 'idle' && working.has(ref.session)))) return { state: 'running' };
      // Looked at again right before anything is pushed: the same repo, still private or agreed by name.
      const now = await this.remote(ref.projectId);
      if (now?.repo !== ref.repo || (now.private !== true && !ref.named)) return { state: 'failed', why: 'the repository is not the one you agreed to any more, so nothing was pushed' };
      // Commits what is left and pushes, only that branch of that repo on top of that commit. An older
      // helper on the PC does not know these fields and refuses, so it pushes nothing.
      const r = await remotes.run(pc.name, 'session-save', { session: ref.session, requestId: `${ref.requestId}-save`.slice(0, 64), expectRepo: ref.repo, expectBranch: ref.branch, base: ref.base }, commandMs);
      const got = r.result || r;
      return { state: 'done', head: got.head };
    },
    stop: async () => ({ stopped: false }), // the machine protocol has no stop command yet
  };
}

/**
 * config: {dir, home, env}. projects: the gateway's projects engine. remotes: createRemotes().
 * limits: async () => GET /v1/limits. health: async () => this Mac's health. paused(harness): the owner's
 * own pause switch. notify({room, title, text, resumeAt?}): tell the phone.
 * `overrides` replaces parts in tests.
 */
export function createRoomsGateway({ config, projects, remotes, limits, health, paused = () => null, notify, log = (m) => console.error(`crew: ${m}`), tickMs = 60_000, overrides = {} }) {
  const { dir, home = os.homedir(), env = process.env } = config;
  const root = path.join(dir, 'rooms');
  const exists = () => {
    try {
      return fs.readdirSync(root).some((n) => ROOM.test(n));
    } catch {
      return false;
    }
  };
  let loading = null, timer = null, soon = null, closed = false;

  async function build() {
    const [{ createRooms }, { createRunner }, { createRoomGit }, { createAccounts }, { createOrcaCli, defaultResolver }, { createLogins }, { createMeters }, { orcaAccounts }] = await Promise.all([
      import('../rooms/rooms.mjs'), import('../rooms/runner.mjs'), import('../rooms/git.mjs'), import('./projects/accounts.mjs'), import('./projects/cli.mjs'), import('./projects/logins.mjs'), import('./meters.mjs'), import('./projects/linked.mjs'),
    ]);
    const resolveCli = defaultResolver({ env, home });
    // Crew's own accounts first, Orca's after them: the same list the projects screen uses.
    const accounts = overrides.accounts || createLogins({ env, home, dir, resolveCli, orcaList: orcaAccounts({ env, resolveCli }) }).wrap(createAccounts(createOrcaCli({ env, resolveCli }), { file: path.join(dir, 'projects', 'account-restore.json') }));
    const findProject = overrides.findProject || (await projectLookup({ home, env }));
    const runner = overrides.runner || createRunner({
      dir: root, env, withAccount: (id, start) => accounts.launch(id, start),
      ...Object.fromEntries([['claudePath', 'claude'], ['codexPath', 'codex'], ['agyPath', 'agy']].map(([k, bin]) => [k, resolveCli(bin)?.cmd || bin])),
    });
    // The default logins are asked directly: the gateway's own numbers can be those of an Orca account,
    // which a room cannot run as.
    const meters = overrides.meters || (env.CREW_METERS === 'off' ? {} : createMeters({ env, home, dir: path.join(root, '.meter'), resolveCli }));
    const readings = {};
    const defaults = async () => {
      for (const tool of ['claude', 'codex', 'antigravity']) {
        const meter = meters[tool];
        const r = (readings[tool] ??= { asked: -Infinity });
        const every = r.got?.outOfCredits ? Math.max(meter?.every || 0, 3600_000) : meter?.every;
        if (!meter || Date.now() - r.asked < every) continue;
        r.asked = Date.now();
        const reading = Promise.resolve(meter.read()).then((got) => got && ((r.got = got), (r.at = Date.now())), () => {});
        if (!r.got) await reading; // the first time it is worth waiting: unknown usage is not used
      }
      return { tools: ['claude', 'codex', 'antigravity'].map((id) => ({ id, windows: readings[id].got?.windows || [], ...(readings[id].at ? { asOf: readings[id].at } : {}), ...(readings[id].got?.outOfCredits ? { state: 'out of credits' } : {}), ...(readings[id].got?.refused ? { refused: readings[id].got.refused } : {}) })) };
    };
    const rooms = createRooms({
      dir, runner, git: createRoomGit({ env }), log, notify, accounts,
      limits: { get: defaults }, health: { get: () => health?.() },
      projects: { get: findProject },
      places: createPlaces({ projects, remotes, findProject, visibility: overrides.visibility || ghPrivate(env) }),
      paused, onTrouble: note,
      ...overrides.engine,
    });
    if (closed) return rooms;
    await rooms.tick().catch((e) => log(`rooms could not wake (${e.name})`));
    timer = setInterval(() => rooms.tick().catch((e) => log(`rooms tick failed (${e.name})`)), tickMs);
    timer.unref?.();
    return rooms;
  }
  const engine = () => (loading ??= build().catch((e) => {
    loading = null;
    log(`rooms could not be loaded (${e.code || e.name})`);
    throw new Failure(503, 'Rooms could not start on the Mac.');
  }));

  // A room that was running goes on after a restart without anybody asking.
  if (exists()) {
    soon = setTimeout(() => engine().catch(() => {}), 3000);
    soon.unref?.();
  }

  function refuse(members) {
    for (const m of Array.isArray(members) ? members : []) {
      const why = paused(m?.harness);
      if (why) throw new Failure(409, why);
    }
  }

  return {
    /** For server.mjs: (name like "GET /v1/rooms/abc") -> handler or undefined. */
    routes({ json, seconds, ownApp, file = ({ body, type }) => ({ data: body, type }) }) {
      const fixed = {
        'GET /v1/rooms': async () => (loading || exists() ? (await engine()).list() : { rooms: [] }),
        'POST /v1/rooms': async (req) => {
          const body = await json(req);
          refuse(body.members);
          return (await engine()).create(body);
        },
        'GET /v1/rooms/rules': async () => (await engine()).rules(),
        'POST /v1/rooms/rules': async (req) => (await engine()).saveRules(await json(req)),
        'GET /v1/rooms/places': async (req, q) => (await engine()).places(q.get('projectId')),
      };
      return (name) => {
        if (Object.hasOwn(fixed, name)) return fixed[name];
        const [method, url] = String(name).split(' ');
        const found = PATH.exec(url || '');
        if (!found) return undefined;
        const [, id, what] = found;
        if (method === 'GET' && !what) return async (req, q, signal) => (await engine()).read(id, { since: q.get('since'), wait: seconds(q) / 1000, signal });
        if (method === 'GET' && what === 'file') return async (req, q) => file(await (await engine()).file(id, q.get('ref')));
        if (method !== 'POST' || !what || what === 'file') return undefined;
        if (what === 'plan' || what === 'go') return async req => {
          if (!ownApp) throw new Failure(403, 'Use the owner app.');
          await ownApp(req);
          return (await engine())[what](id, await json(req));
        };
        const call = what === 'check' ? 'setCheck' : what;
        return async (req) => (await engine())[call](id, await json(req));
      };
    },
    async close() {
      closed = true;
      clearTimeout(soon);
      clearInterval(timer);
      if (loading) await (await loading.catch(() => null))?.close();
    },
  };
}
