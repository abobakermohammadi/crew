#!/usr/bin/env -S node --max-semi-space-size=1
// Crew gateway: the only thing the watch and phone talk to. Usage: node gateway/server.mjs
import { startBrowser } from './browser/bridge.mjs'; // Crew Browser
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createOwnerMessages } from './owner-messages.mjs';
import { createUpdater } from './update.mjs';
import { createToolUpdates } from './tool-updates.mjs';
import { defaultResolver } from './projects/cli.mjs';
import { readForks } from './projects/fork.mjs';
import { createAccountHomes } from './accounthomes.mjs';
import { createActions } from './actions.mjs';
import { createAttachments, MAX_ATTACHED, decode as decodeAttachments } from './attach.mjs';
import { openCodeSessions } from './opencode.mjs';
import { createWork, folderOf } from './work.mjs';
import { createAttributor } from './attribute.mjs';
import { createBrain } from './brain.mjs';
import { createChat } from './chat.mjs';
import { computerName, loadConfig } from './config.mjs';
import { createExtras } from './extras.mjs';
import { createFeed } from './feed.mjs';
import { createHands } from './hands.mjs';
import { createMentions } from './mention.mjs';
import { createContext } from './context.mjs';
import { createOpen } from './open.mjs';
import { createRemotes } from './remotes.mjs';
import { Failure } from './errors.mjs';
import { createOrca } from './orca.mjs';
import { createPush } from './push.mjs';
import { createDevices } from './devices.mjs';
import { createAway } from './away.mjs';
import { createHello } from './hello.mjs';
import { createState } from './state.mjs';
import { createTeams } from './teams.mjs';
import { baseName, tidier, mask } from './text.mjs';
import { createThinking } from './thinking.mjs';
import { createStruggles, attach as attachStruggles } from './struggles.mjs';
import { createTelegramSetup } from './telegram.mjs';
import { telegramVault } from './telegram-vault.mjs';
import { createRelayClient } from './relay.mjs';
import { checkTailscaleServe, createTelegramSessions, hasTokenInQuery, isPairedPhoneRoute, isProxiedRequest, miniAppHeaders, resolveMiniStatic } from './telegram-session.mjs';

// Packaged address can change with a Crew update; custom addresses stay local.
function defaultRelayAddress() {
  try {
    return JSON.parse(fs.readFileSync(new URL('../relay/address.json', import.meta.url), 'utf8')).address || '';
  } catch {
    return '';
  }
}

const MAX_JSON = 128 * 1024;
const MAX_SEND = Math.ceil(MAX_ATTACHED * 4 / 3) + 1024 * 1024; // allow JSON-escaped slashes from Swift
const MAX_AUDIO = 6 * 1024 * 1024;
const MAX_REPORT = 512 * 1024;

// An oversized upload is still read (and thrown away) so the refusal reaches the client; a huge one is cut off.
function body(req, max) {
  return new Promise((resolve, reject) => {
    const tooBig = () => new Failure(413, 'That is too big.');
    let chunks = [];
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size <= max) chunks.push(d);
      else {
        chunks = [];
        if (size > max * 4) req.destroy();
      }
    });
    req.on('end', () => (size > max ? reject(tooBig()) : resolve(Buffer.concat(chunks))));
    req.on('error', () => reject(new Failure(400, 'The upload broke off.')));
    req.on('close', () => !req.complete && reject(tooBig()));
  });
}
async function json(req, max = MAX_JSON) {
  const raw = await body(req, max);
  let v;
  try {
    v = JSON.parse(raw.toString('utf8'));
  } catch {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Failure(400, 'The request is not valid JSON.');
  return v;
}

const seconds = (q) => Math.min(Math.max(Number(q.get('wait')) || 0, 0), 25) * 1000;
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

function guard(token, { limit = 10, windowMs = 60_000, header = 'x-crew-token' } = {}) {
  const good = digest(token);
  const misses = new Map(); // ip -> {n, until}
  return (req) => {
    const ip = req.socket.remoteAddress || '';
    const now = Date.now();
    let m = misses.get(ip);
    if (m && now > m.until) misses.delete(ip), (m = undefined);
    if (m && m.n >= limit) throw new Failure(429, 'Too many wrong tries. Wait a minute.');
    if (crypto.timingSafeEqual(digest(req.headers[header] ?? ''), good)) return;
    if (misses.size > 1000) misses.clear();
    misses.set(ip, { n: (m?.n || 0) + 1, until: m?.until || now + windowMs });
    throw new Failure(401, 'Pair this device with your Mac first.');
  };
}

const thisMac = (req) => {
  const from = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return loopback(req) || Object.values(os.networkInterfaces()).some((list) => list?.some((n) => n.address === from));
};
const loopback = (req) => /^(::1|(::ffff:)?127\.0\.0\.1)$/.test(req.socket.remoteAddress || '');

/** The screen transport is a separate part; the gateway works without it, and loads it when somebody first asks for a screen. */
function attach(server, context) {
  const others = server.listeners('request');
  let loading = null;
  const load = () => (loading ??= import('./screen.mjs').then((screen) => {
    server.off('request', request).off('upgrade', upgrade);
    for (const handler of others) server.on('request', handler);
    screen.attachScreen(server, context); // takes both events over, with its own checks
  }).catch((e) => {
    loading = null;
    throw (console.error(`crew: screen sharing is unavailable (${e?.name || 'error'})`), e);
  }));
  function request(req, res) {
    const plain = () => { for (const handler of others) handler.call(server, req, res); };
    if (!/^\/v1\/screen\//.test(req.url)) return plain();
    load().then(() => server.emit('request', req, res), plain);
  }
  function upgrade(req, socket, head) {
    const gone = () => socket.destroy();
    socket.on('error', gone);
    load().then(() => (socket.destroyed ? null : server.emit('upgrade', req, socket, head)), gone);
  }
  server.removeAllListeners('request').on('request', request).on('upgrade', upgrade);
}

export async function start(env = process.env, opts = {}) {
  // Where this server was started says nothing about a chat's folder, and some tools (OpenCode) trust it over their own.
  for (const name of ['PWD', 'OLDPWD', 'INIT_CWD']) delete env[name];
  // Started from inside a Claude Code session (an update made by an agent): its private settings are not ours, and
  // with them Claude Code says it is not signed in.
  if (env.CLAUDECODE) for (const name of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_|ANTHROPIC_BASE_URL$)/.test(name)) delete env[name];
  const onThisMac = opts.onThisMac ?? thisMac;
  const config = loadConfig(env);
  const struggles = attachStruggles(createStruggles({ dir: config.dir }));
  struggles.gatewayStart();
  const tidy = tidier(config.home);
  const tmpName = computerName();
  const deck = config.deckDir ? (await import('./deck.mjs')).createDeck(config, opts) : (await import('./own.mjs')).createOwnDeck(config, { machine: tmpName, ...opts.own });
  const orca = createOrca(config, opts);
  const brain = createBrain(config, opts.brain);
  const push = createPush(config);
  const devices = createDevices();
  let server;
  const away = createAway({ port: () => server?.address?.()?.port || config.port, fp: config.fp, env, devices, ...opts.away });
  const teams = createTeams(config, { ...opts.teams, accountRoots: (tool) => accountHomes.roots(tool) });
  let state, chat, extras, actions;
  const hands = createHands({ tidy, onChange: () => state.changed(), ...opts.hands });
  const feed = createFeed({ ...config, tidy, ...opts.feed });
  const remotes = createRemotes({ localName: () => tmpName, tidy, file: path.join(config.dir, 'remote-seen.json'), ...opts.remotes });
  const openChats = createOpen(config);
  const attachments = createAttachments(config.dir, id => actions?.queue.waiting(id));
  const work = createWork(config);
  // Pictures in chats, and the ways to carry a chat on elsewhere: loaded when first asked.
  let pictures, ways, space, slash;
  const slashOf = () => (slash ??= import('./commands.mjs').then((m) => m.createCommands({ home: config.home, env, ...opts.commands })));
  // Names of files and folders for "@" in a field (mention.mjs).
  const mentions = createMentions({ home: config.home, env });
  // "Also in the Claude app" (phonechats.mjs): loaded at the first chat that needs it.
  let phones, phoning;
  const phoneOf = () => (phoning ??= import('./phonechats.mjs').then((m) => (phones = m.createPhoneChats({
    home: config.home, dir: config.dir, env, flags: async (id) => (await extras.projects?.flagsOf(id)) ?? { choice: [] },
    approve: deck.request, onChange: () => state.changed(), ...opts.phone,
  }))));
  // Codex turns that can be steered (codexturns.mjs), loaded at the first send to a Codex chat.
  let turns, turning;
  const turnsOf = () => (turning ??= import('./codexturns.mjs').then((m) => (turns = m.createCodexTurns({ home: config.home, env, onChange: () => state.changed(), ...opts.codexTurns }))));
  const codex = env.CREW_METERS === 'off' && !opts.codexTurns ? null : {
    async send(chat) {
      // With a plugin connected, the usual way: it hands the tool Crew's plugin server.
      if (fs.existsSync(path.join(config.dir, 'plugins.json'))) return false;
      const go = async (flags) => (await turnsOf()).send({ ...chat, ...flags });
      return extras.projects?.codexTurn ? extras.projects.codexTurn(chat.sessionId, go) : go({});
    },
    steer: async (id, text) => !!(await turns?.steer(id, text)),
    stop: (id) => !!turns?.stop(id),
    busy: (id) => !!turns?.busy(id),
  };
  // Undo of a turn (checkpoints.mjs), loaded at the first turn or the first question about one.
  let points, pointing;
  const pointsOf = () => (pointing ??= import('./checkpoints.mjs').then((m) => (points = m.createCheckpoints({ dir: config.dir, env, ...opts.checkpoints }))));
  let finding;
  const searchOf = () => (finding ??= import('./search.mjs').then((m) => m.createSearch({
    tidy, sources: async () => {
      await state.current();
      return state.sources().map((s) => ({ ...s, title: state.agent(s.agentId)?.title }));
    },
  })));
  // A turn stopped at a limit (limithold.mjs): loaded when asked, or at once when something is waiting.
  let holding, holds;
  const holdOf = () => (holding ??= import('./limithold.mjs').then((m) => (holds = m.createLimitHold({
    dir: config.dir,
    async find(id) {
      await state.current();
      const info = state.info(id);
      const tool = info && { 'Claude Code': 'claude', Codex: 'codex', 'Codex bot': 'codex' }[info.tool];
      return tool && info.local && info.file ? { sessionId: info.sessionId, tool, file: info.file } : null;
    },
    accounts: () => extras.projects.loginStatus(),
    pin: (tool, account, chat) => extras.projects.pinAccount(tool, account, chat),
    goOn: (agent, words, requestId) => actions.goOn(agent, words, requestId),
    ...opts.limitHold,
  }))));
  const phone = {
    send: async (m) => (await phoneOf()).send(m),
    start: async (m) => (await phoneOf()).start(m),
    stop: (id) => phones?.stop(id),
    busy: (id) => !!phones?.busy(id),
    close: (id) => phones?.close(id),
  };
  const picturesOf = () => (pictures ??= import('./pictures.mjs').then((m) => m.createPictures({ dir: config.dir, env, work })));
  const spaceOf = () => (space ??= import('./space.mjs').then((m) => m.createSpace({ home: config.home, dir: config.dir, env, contextOf, ...opts.space })));
  const waysOf = () => (ways ??= import('./ways.mjs').then((m) => m.createWays({ home: config.home, dir: config.dir, env, ...opts.ways })));
  async function agentOf(id) {
    await state.current();
    const info = typeof id === 'string' ? state.info(id) : null;
    if (!info || info.source === 'chief' || info.source === 'remote') throw new Failure(info ? 409 : 404, info ? 'That is only for agents on this Mac.' : 'That agent is not there any more.');
    return { info, agent: state.agent(id) };
  }
  const contextOf = createContext();
  const accountHomes = createAccountHomes(config);
  state = createState({
    queued: (id) => actions?.queue.count(id) || 0,
    codexBusy: (id) => !!turns?.busy(id),
    phone: () => phones, roomsDir: path.join(config.dir, 'rooms'),
    home: config.home, dir: config.dir, crewStarted: () => extras?.runs() ?? [], ownSessions: () => openCodeSessions(extras?.runs() ?? []), accountSessions: accountHomes.sessions, openChats, contextOf, deck, orca, teams, hands, remotes, tidy, localName: tmpName, timings: opts.timings,
    onUpdate: (snapshot, ...more) => (push.update(snapshot, ...more), extras?.onState(snapshot)),
    wanted: push.wanted, rest: () => chat.forget(),
  });
  remotes.onChange(() => state.changed());
  const attributor = createAttributor({ state, ...opts.attribute });
  const ownerMessages = createOwnerMessages({ home: config.home, dir: config.dir, state, accountRoots: accountHomes.roots });
  actions = createActions({ ownerMessages, state, deck, orca, remotes, extras: () => extras, openChats, attachments, phone, codex, dir: config.dir, queueTimings: opts.queue, checkpoint: async (turn) => (await pointsOf()).before(turn), atLimit: async (id) => (await holdOf()).held(id) });
  attachments.sweep();
  const queued = async id => actions.queue.has(id) ? actions.queue.of(id, (await picturesOf()).uploadRef) : [];
  chat = createChat({ state, deck, orca, remotes, extras: () => extras, tidy, home: config.home, accountRoots: accountHomes.roots, pictures: picturesOf, queued, forkOf: (sessionId) => readForks(config.dir)[sessionId], timings: opts.chatTimings });
  const thinking = createThinking({ state, actions, chat, brain, tidy, tmpDir: opts.tmpDir, handoffTimeout: opts.handoffTimeout });
  const check = guard(config.token, opts.rate);
  const tgSessions = createTelegramSessions(opts.telegramSessions);
  let telegram;
  const tgConfig = () => (typeof opts.telegram === 'function' ? opts.telegram() : opts.telegram) || telegram?.secret() || null;
  const isLocalDirect = (req) => !req.tgSession && !isProxiedRequest(req) && onThisMac(req);
  const authorize = (req) => {
    if (req.tgSession) return true;
    if (tgSessions.verify(req)) throw new Failure(403, 'Telegram sessions may not open that.');
    // Tailscale Serve hands requests over from this very computer, so they would look like the owner's own app.
    // Through it there is only the mini app with its own session.
    if (isProxiedRequest(req)) throw new Failure(403, 'Open Crew itself for that.');
    return (check(req), true);
  }; // also used by screen.mjs
  const agentCheck = guard(config.agentToken, { ...opts.rate, header: 'x-crew-agent-token' });
  const machineCheck = guard(config.machineToken, { ...opts.rate, header: 'x-crew-machine-token' });
  const shares = new Map(); // project -> times, for the hourly limit

  // Which agent is calling, when the process tree says so for certain.
  async function caller({ pid, cwd }) {
    await state.current();
    const key = Number.isInteger(pid) && pid > 1 ? await teams.whoIs(pid).catch(() => null) : null;
    const known = key && state.who(key);
    const project = baseName(typeof cwd === 'string' ? cwd : '');
    return known || { project, by: 'agent' };
  }
  function allowShare(project) {
    const now = Date.now();
    const recent = (name) => (shares.get(name) || []).filter((at) => now - at < 3600_000);
    const mine = recent(project);
    const every = recent(''); // and a ceiling over all projects together
    if (mine.length >= 20 || every.length >= 60) throw new Failure(429, 'That is enough sharing for this hour.');
    if (shares.size > 200) shares.clear();
    shares.set(project, [...mine, now]);
    shares.set('', [...every, now]);
  }

  extras = await createExtras({
    ownApp: req => ownApp(req),
    config, state, actions, chat, feed, remotes, brain, push, tidy, machineName: tmpName, seconds, json,
    limits: () => readLimits(), health: async () => (await mac()).get(),
    modules: opts.modules, projectsOptions: { live: phone }, ...opts.extras,
  });
  const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
  let routes = {};
  const dispatchRelay = async ({ method, path: reqPath, body }) => {
    const parsed = new URL(reqPath, 'https://crew.invalid');
    const name = `${method} ${parsed.pathname}`;
    const handler = routes[name] ?? extras.routes[name] ?? extras.rooms(name);
    if (!handler) throw new Failure(404, 'There is nothing here.');
    const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
    const fakeReq = Readable.from(payload.length ? [payload] : []);
    fakeReq.method = method;
    fakeReq.url = reqPath;
    fakeReq.headers = { 'content-type': 'application/json', 'content-length': String(payload.length) };
    fakeReq.socket = { remoteAddress: '127.0.0.1' };
    fakeReq.tgSession = { userId: tgConfig()?.ownerId, via: 'relay' };
    const ctrl = new AbortController();
    return handler(fakeReq, parsed.searchParams, ctrl.signal);
  };
  const relay = opts.relay || createRelayClient({
    dir: config.dir,
    credentials: () => tgConfig(),
    dispatch: dispatchRelay,
    getApproval: (id) => (state.snapshot().approvals || []).find((a) => a.id === id) || null,
    relayUrl: opts.relayUrl ?? env.CREW_RELAY_URL ?? defaultRelayAddress(),
    enabled: opts.relayEnabled ?? false,
    allowLoopback: Boolean(opts.relayAllowLoopback),
    ...(opts.relayOptions || {}),
  });
  telegram = createTelegramSetup({
    dir: config.dir,
    vault: opts.telegramVault || telegramVault(config.dir),
    picture: path.join(webDir, 'alfred-telegram.jpg'),
    relay,
    use: async (t) => { await extras.wake(); return extras.chief?.useTelegram?.(t); },
    ...(opts.telegramSetup || {}),
  });
  await telegram.start();

  // Loaded when first asked, so it costs nothing at rest.
  let limits;
  let stats;
  const readLimits = async () => {
    limits ??= Promise.all([import('./limits.mjs'), import('./meters.mjs')]).then(([m, { createMeters }]) => m.createLimits({
      home: config.home, dir: config.dir, resting: () => extras.resting(), onLimits: (value) => extras.onLimits(value), orca: () => orca.limits(),
      // CREW_METERS=off: never run the CLIs to ask (tests).
      meters: env.CREW_METERS === 'off' ? {} : createMeters({ env, home: config.home, dir: config.dir }),
      ...opts.limits,
    }));
    return (await limits).get();
  };

  let health;
  const mac = () => (health ??= process.platform === 'win32' ? ownPc() : import('./health.mjs').then((m) => m.createHealth({ env, home: config.home, machineName: tmpName, ...opts.health })));
  // A PC measures itself the way the helper does for a Mac.
  const ownPc = async () => {
    const pc = (await import('../windows/health.mjs')).createHealth({ env, home: config.home, dir: config.dir, ...opts.health });
    return {
      get: async () => ({ name: tmpName, platform: 'windows', at: Date.now(), ...(await pc.read()) }),
      close: async ({ id, force }) => ({ ok: true, ...(await pc.close(id, force).catch((e) => { throw new Failure(409, e.message); })) }),
    };
  };
  async function closeOn({ machine, id, force }) {
    if (machine === tmpName) return (await mac()).close({ id, force });
    if (!remotes.health().some((m) => m.name === machine)) throw new Failure(404, 'That machine is not connected.');
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Failure(400, 'Which one?');
    const r = await remotes.run(machine, 'close', { target: id, force: force === true }, 15_000);
    return { ok: true, closed: r.closed === true };
  }

  // Each token opens only its own group of routes.
  const agentRoutes = {
    // The permission hook (hook.mjs) waits here for the owner's answer.
    'POST /agent/approval': async (req, q, signal) => {
      if (!deck.request) throw new Failure(404, 'There is nothing here.');
      return deck.request(await json(req, MAX_REPORT), signal);
    },
    'POST /agent/hands': async (req) => {
      const b = await json(req);
      const who = await caller(b);
      const hand = hands.create(b, who);
      attributor.find('ask_for_hands', b, who, (source) => hands.attribute(hand.id, source));
      return hand;
    },
    'GET /agent/hands': (req, q, signal) => hands.wait(q.get('id'), seconds(q), signal),
    'DELETE /agent/hands': (req, q) => hands.withdraw(q.get('id')),
    'POST /agent/share': async (req) => {
      const b = await json(req);
      const who = await caller(b);
      allowShare(who.project || '?');
      const shared = feed.share(b, who);
      attributor.find('share', b, who, (source) => feed.attribute(shared.id, source));
      return shared;
    },
    // One short note from an agent about what went wrong. Never chat text or paths (masked again in struggles.mjs).
    'POST /agent/note': async (req) => {
      const b = await json(req, 1024);
      if (typeof b?.text !== 'string' || !b.text.trim()) throw new Failure(400, 'Write one short line.');
      if (b.text.length > 200) throw new Failure(400, 'Keep it to 200 characters.');
      const id = struggles.addAgent({ text: b.text });
      if (!id) throw new Failure(400, 'Write one short line.');
      return { ok: true };
    },
  };
  const machineRoutes = {
    'POST /v1/machine/report': async (req) => {
      remotes.report(await json(req, MAX_REPORT));
      return { ok: true, next: state.active() ? 3 : 30 };
    },
    'GET /v1/machine/commands': (req, q, signal) => remotes.commands(q.get('name'), seconds(q), signal),
    'POST /v1/machine/progress': async (req) => remotes.progress(await json(req)),
    'POST /v1/machine/result': async (req) => remotes.result(await json(req, MAX_REPORT)),
  };

  let setup;
  const setupOf = () => (setup ??= import('./setup.mjs').then((m) => m.createSetup({ env, home: config.home })));
  const hello = createHello({
    configDir: config.dir,
    chiefDir: path.join(config.dir, 'chief'),
    now: opts.now,
    onMet: async (line) => {
      const c = await extras.wake().catch(() => null);
      c?.met?.(line);
    },
  });
  async function welcomeTools(device) {
    if (opts.welcomeTools) return opts.welcomeTools(device);
    if (env.CREW_ALONE) {
      try {
        const s = await (await setupOf()).status();
        return (s.tools || []).map((t) => ({ id: t.id, name: t.name, installed: !!t.installed, signedIn: t.signedIn }));
      } catch {
        return [];
      }
    }
    try {
      const place = device === 'windows' ? 'windows' : 'mac';
      const got = await extras.projects?.harnesses?.(place);
      const list = got?.harnesses || [];
      return list.map((h) => ({
        id: h.id,
        name: h.name,
        installed: h.ready === true || !/not installed/i.test(h.why || ''),
        signedIn: h.ready === true ? true : /not installed/i.test(h.why || '') ? false : false,
        ready: h.ready === true,
      }));
    } catch {
      return [];
    }
  }
  let pc;
  const pcOf = () => (pc ??= import('./pc.mjs').then((m) => m.createPc({ env, home: config.home, config, folderOf: async (id) => extras.projects?.folderOfProject?.(id),
    accounts: extras.projects && { list: () => extras.projects.accounts(), withAccount: (id, start) => extras.projects.withAccount(id, start) } })));
  let skills;
  const skillsOf = () => (skills ??= import('./skills.mjs').then((m) => m.createSkills({ home: config.home, dir: config.dir, ...(opts.skills || {}) })));
  const ownApp = (req) => {
    if (req.tgSession || isProxiedRequest(req) || !loopback(req) || req.headers.origin) throw new Failure(403, 'Do this in Crew on this PC.');
  };
  const updater = opts.updater ?? createUpdater({
    configDir: config.dir,
    env,
    isBusy: async () => {
      const snap = await state.current();
      const working = (snap?.agents || []).filter((a) => a.state === 'working' || (actions?.queue.count(a.id) || 0) > 0).length;
      return { busy: working > 0, running: working };
    },
    ...(opts.update || {}),
  });
  const toolUpdates = opts.toolUpdates ?? createToolUpdates({
    resolveCli: opts.resolveToolCli ?? defaultResolver({ env, home: config.home }), env, configDir: config.dir,
    isBusy: async (id) => {
      const snap = await state.current();
      const names = { claude: ['claude', 'claude code'], codex: ['codex'], antigravity: ['antigravity', 'agy'], opencode: ['opencode', 'open code'] }[id] || [id];
      return (snap?.agents || []).filter((a) => a.state === 'working' && [a.tool, a.agent, a.harness, a.kind].some((v) => names.includes(String(v || '').toLowerCase()))).length;
    },
    ...(opts.toolUpdateOptions || {}),
  });
  routes = {
    'GET /v1/state': (req, q, signal) => state.read({ since: q.get('since'), wait: seconds(q), signal }),
    'GET /v1/state/older': () => (deck.older ? deck.older() : { sessions: [] }),
    'GET /v1/chat': (req, q, signal) => chat.read({ agent: q.get('agent'), limit: q.get('limit'), since: q.get('since'), wait: seconds(q), signal }),
    'GET /v1/chat/commands': async (req, q) => {
      await state.current();
      const commands = await slashOf();
      if (!q.get('agent')) {
        const harness = q.get('harness');
        if (!/^(claude|codex|opencode|antigravity)$/.test(harness || '')) throw new Failure(400, 'Which tool?');
        const project = q.get('project');
        return commands.list({ harness, cwd: project ? await extras.projects?.folderOfProject?.(project).catch(() => undefined) : undefined });
      }
      const info = state.info(q.get('agent'));
      if (!info) throw new Failure(404, 'That agent is not there any more.');
      const harness = { 'Claude Code': 'claude', Codex: 'codex', 'Codex bot': 'codex', OpenCode: 'opencode' }[info.tool];
      if (!info.local || !harness) return { commands: [] };
      const { accountEnv } = await import('./ways.mjs');
      return commands.list({ harness, cwd: folderOf(info), account: accountEnv(config.dir, harness, info.file) });
    },
    // File and folder names for "@" in a chat or a new chat: that project's folder only.
    'GET /v1/chat/files': async (req, q) => {
      const agent = q.get('agent');
      if (!agent) {
        const project = q.get('project');
        if (typeof project !== 'string' || !/^[a-f0-9]{16}$/.test(project)) throw new Failure(400, 'Which project?');
        const folder = await extras.projects?.folderOfProject?.(project).catch(() => undefined);
        return folder ? mentions.list({ folder }) : { names: [] };
      }
      await state.current();
      const info = state.info(agent);
      if (!info) throw new Failure(404, 'That agent is not there any more.');
      if (!info.local) return { names: [] };
      const folder = folderOf(info);
      return folder ? mentions.list({ folder }) : { names: [] };
    },
    'GET /v1/chat/space': async (req, q) => {
      await state.current();
      const info = state.info(q.get('agent'));
      if (!info) throw new Failure(404, 'That agent is not there any more.');
      const file = chat.fileOf(info);
      if (!file) throw new Failure(404, 'That chat does not say how full it is.');
      return (await spaceOf()).space(info, file);
    },
    'GET /v1/chat/ways': async (req, q) => {
      await state.current();
      const id = q.get('agent');
      const info = state.info(id);
      if (!info) throw new Failure(404, 'That agent is not there any more.');
      return (await waysOf()).ways(info, state.agent(id));
    },
    'POST /v1/chat/app': async (req) => {
      const b = await json(req);
      if (typeof b.on !== 'boolean') throw new Failure(400, 'Say on or off.');
      await state.current();
      const info = typeof b.agent === 'string' ? state.info(b.agent) : null;
      if (!info) throw new Failure(404, 'That agent is not there any more.');
      if (!state.agent(b.agent).claudeApp) throw new Failure(409, 'This chat cannot be put in the Claude app.');
      // Another writer: a window on this Mac, or a run still going.
      if (b.on && (info.run || (await openChats.read(true)).has(info.sessionId))) throw new Failure(409, 'It is busy or open elsewhere. Try again when it is done.');
      const out = await (await phoneOf()).set(info.sessionId, b.on, info.cwd);
      state.changed(true);
      return out;
    },
    'POST /v1/chat/mark': async (req) => {
      const b = await json(req);
      await state.current();
      const info = typeof b.agent === 'string' ? state.info(b.agent) : null;
      if (!info || info.source === 'chief') throw new Failure(info ? 409 : 404, info ? 'Chief keeps its own name.' : 'That agent is not there any more.');
      const out = (await waysOf()).mark(b.agent, b);
      state.changed(true);
      return out;
    },
    'GET /v1/brief': () => thinking.brief(),
    'GET /v1/limits': () => readLimits(),
    // What went wrong, for the owner's own app only. The server never sends it anywhere.
    'GET /v1/skills': async (req) => (ownApp(req), (await skillsOf()).list()),
    'GET /v1/skills/preview': async (req, q) => (ownApp(req), (await skillsOf()).preview(q.get('id'))),
    'POST /v1/skills': async (req) => {
      ownApp(req);
      const b = await json(req, 64 * 1024);
      const s = await skillsOf();
      if (b.action === 'preview') return s.preview(b.id);
      if (b.action === 'add') return s.add(b);
      if (b.action === 'remove') return s.remove(b);
      throw new Failure(400, 'Say preview, add or remove.');
    },
    'GET /v1/struggles': async (req) => (ownApp(req), struggles.view()),
    'POST /v1/struggles': async (req) => {
      ownApp(req);
      const b = await json(req, 4096);
      if (b.do === 'add') struggles.add({ text: b.text });
      else if (b.do === 'remove') struggles.remove(b.id);
      else if (b.do === 'sent') struggles.sent();
      else if (b.do === 'later') struggles.later();
      else if (b.do === 'clear') struggles.clear();
      else throw new Failure(400, 'Add, remove, sent, later or clear.');
      return struggles.view();
    },
    'GET /v1/telegram': async (req) => {
      ownApp(req);
      await extras.wake();
      return extras.telegramHand() ? { step: 'hand', message: 'Connected by hand' } : telegram.view();
    },
    'POST /v1/telegram': async (req) => {
      ownApp(req);
      await extras.wake();
      if (extras.telegramHand()) throw new Failure(409, 'Connected by hand. Change chief.json to manage this connection.');
      return telegram.change(await json(req, 4096));
    },
    'GET /v1/stats': async (req, q) => {
      // Loaded and counted only when someone opens the card.
      stats ??= import('./stats.mjs').then((m) => m.createStats({ home: config.home, dir: config.dir, env, machineName: tmpName, machines: remotes.usage, accountRoots: accountHomes.roots, ...opts.stats }));
      return (await stats).read(q.get('range') || 'all');
    },
    'GET /v1/todos': async (req, q) => {
      await state.current();
      return chat.todos(q.get('agent'));
    },
    'GET /v1/changes': async (req, q) => {
      const { info } = await agentOf(q.get('agent'));
      return { agent: q.get('agent'), ...(await work.changes(folderOf(info))) };
    },
    'GET /v1/tasks': async (req, q) => {
      const id = q.get('agent');
      const { info, agent } = await agentOf(id);
      const workers = state.workersOf(id).map(({ agent: w }) => ({
        id: w.id, title: w.title, kind: 'agent', state: w.state, doing: w.doing, at: w.at,
        ...(state.agent(w.id) ? { agentId: w.id } : {}),
      }));
      // Tool calls still running in its own transcript (a long command, a background job).
      const open = agent.state === 'working' || agent.state === 'waiting' ? (await chat.messages(id, 30).catch(() => [])) : [];
      const calls = open.filter((m) => m.role === 'tool' && m.status === 'running').map((m) => ({
        id: m.id, title: [m.name, m.text].filter(Boolean).join(' ').slice(0, 120), kind: 'tool', state: 'working', doing: '', at: agent.at,
      }));
      return { agent: id, tasks: [...calls, ...workers.sort((a, b) => b.at - a.at)].slice(0, 100) };
    },
    'GET /v1/artifacts': async (req, q) => {
      const id = q.get('agent');
      const { info } = await agentOf(id);
      const sources = [info.file, ...state.workersOf(id).map((w) => w.file)].filter(Boolean).slice(0, 40);
      return { agent: id, artifacts: work.artifacts(id, folderOf(info), sources) };
    },
    'GET /v1/artifact': async (req, q) => {
      const id = String(q.get('id'));
      const small = q.get('size') === 'small';
      if (!small && !id.startsWith('p-')) return work.artifact(id);
      const p = await picturesOf();
      const found = id.startsWith('p-') ? p.picture(id) : work.artifact(id);
      return small ? p.small(found.data) : found;
    },
    'GET /v1/health': async () => ({ machines: [await (await mac()).get(), ...remotes.health()] }),
    'POST /v1/health/close': async (req) => closeOn(await json(req)),
    'GET /v1/feed': async (req, q) => {
      await state.current();
      feed.refresh(state.sources());
      return feed.page({ before: q.get('before'), limit: q.get('limit'), saved: q.get('saved') === '1' });
    },
    'POST /v1/feed/save': async (req) => feed.keepForever(await json(req)),
    'GET /v1/feed/image': (req, q) => feed.image({ id: q.get('id'), size: q.get('size') }),
    'POST /v1/hands': async (req) => hands.answer(await json(req)),
    'POST /v1/voice/warm': () => {
      brain.warm();
      return { ok: true, warm: brain.warmed() }; // ask again until warm is true
    },
    'POST /v1/start-files': async req => attachments.startFiles((await json(req, MAX_SEND)).attachments),
    'POST /v1/picture-notes': async req => {
      const body = await json(req, MAX_SEND);
      const files = decodeAttachments(body.attachments);
      if (!files.length || files.some(f => !f.image)) throw new Failure(400, 'Choose a picture.');
      const key = crypto.createHash('sha256').update(JSON.stringify(body.attachments)).digest('hex');
      return { paths: attachments.save(key, files).map(f => f.path) };
    },
    'POST /v1/send': async (req) => actions.send(await json(req, MAX_SEND)),
    'GET /v1/queue/file': (req, q) => actions.queue.attachment(q.get('agent'), q.get('id'), Number(q.get('index') ?? -1)),
    'GET /v1/search': async (req, q, signal) => (await searchOf())({ q: q.get('q'), signal }),
    // What each turn changed, and the owner's own Commit button.
    'GET /v1/chat/turns': async (req, q) => ({ turns: await (await pointsOf()).turns(q.get('agent')) }),
    'GET /v1/chat/turn': async (req, q) => (await pointsOf()).diff(q.get('agent'), q.get('turn'), mask),
    'GET /v1/chat/commit': async (req, q) => {
      const { info } = await agentOf(q.get('agent'));
      return (await import('./commit.mjs')).plan(folderOf(info), env);
    },
    'POST /v1/chat/commit': async (req) => {
      const b = await json(req);
      const { info } = await agentOf(b.agent);
      return (await import('./commit.mjs')).commit(folderOf(info), b, env);
    },
    'GET /v1/chat/undo': async (req, q) => (await pointsOf()).look({ agent: q.get('agent'), text: q.get('text'), at: Number(q.get('at')) || 0 }),
    'POST /v1/chat/undo': async (req) => (await pointsOf()).undo(await json(req)),
    'GET /v1/chat/limit': async (req, q) => (await holdOf()).look(q.get('agent')),
    'POST /v1/chat/limit': async (req) => {
      const b = await json(req);
      return (await holdOf()).choose({ agent: b.agent, what: b.do, account: b.account });
    },
    // Change, send now or take back a message that is still waiting.
    'POST /v1/queue': async (req) => actions.queue.change(await json(req)),
    'POST /v1/answer': async (req) => actions.answer(await json(req)),
    'POST /v1/stop': async (req) => actions.stop(await json(req)),
    'POST /v1/away': async (req) => actions.away(await json(req)),
    'POST /v1/handoff': async (req) => thinking.handoff(await json(req)),
    'POST /v1/device': async (req) => {
      const registration = await json(req);
      if (!push.register(registration)) throw new Failure(400, 'That is not a device registration.');
      if (!onThisMac(req)) devices.registered(req, registration.kind);
      return { ok: true };
    },
    // A PC on its own: its tools, their installers and sign-ins. Its own app only.
    ...(env.CREW_ALONE ? {
      'GET /v1/pc/network': async (req) => (ownApp(req), (await pcOf()).network()),
      'POST /v1/pc/network': async (req) => (ownApp(req), (await pcOf()).setNetwork((await json(req, 1024)).on)),
      'POST /v1/pc/away/open': async (req) => (ownApp(req), away.open()),
      'GET /v1/pc/clean': async (req) => (ownApp(req), (await pcOf()).preview()),
      'POST /v1/pc/clean': async (req) => (ownApp(req), (await pcOf()).clean(await json(req, 4096))),
      'POST /v1/pc/chat': async (req) => (ownApp(req), (await pcOf()).chat(await json(req, 16_384))),
      'POST /v1/pc/terminal': async (req) => (ownApp(req), (await pcOf()).terminal((await json(req, 1024)).project)),
      'GET /v1/setup': async (req) => (ownApp(req), (await setupOf()).status()),
      'POST /v1/setup': async (req) => (ownApp(req), (await setupOf()).change(await json(req, 1024))),
    } : {}),
    'GET /v1/welcome': async (req, q) => {
      const device = q.get('device') || (env.CREW_ALONE ? 'pc' : req.tgSession ? 'mini' : 'mac');
      return hello.status({ device, replay: q.get('replay') === '1', tools: await welcomeTools(device) });
    },
    'POST /v1/welcome': async (req) => {
      const b = await json(req, 4096);
      const device = b.device || (env.CREW_ALONE ? 'pc' : req.tgSession ? 'mini' : 'mac');
      return hello.act(b, { device, tools: await welcomeTools(device) });
    },
    'GET /v1/away': async (req) => {
      if (req.headers.origin) throw new Failure(403, 'Not from a web page.');
      return away.status();
    },
    'GET /v1/devices': async (req) => {
      if (req.headers.origin) throw new Failure(403, 'Not from a web page.');
      return devices.list();
    },
    'GET /v1/update': async (req) => (ownApp(req), updater.status()),
    'POST /v1/update': async (req) => {
      ownApp(req);
      const b = await json(req, 1024);
      if (b.do === 'check') return updater.check({ force: true });
      if (b.do === 'later') return updater.later();
      if (b.do === 'apply') return updater.apply({ wait: b.wait === true });
      throw new Failure(400, 'Say check, later or apply.');
    },
    'GET /v1/tool-updates': async (req) => (ownApp(req), toolUpdates.status()),
    'POST /v1/tool-updates': async (req) => {
      ownApp(req);
      const b = await json(req, 1024);
      if (b.do === 'check') return toolUpdates.check();
      if (b.do === 'apply' && typeof b.tool === 'string') return toolUpdates.apply(b.tool, { wait: b.wait === true });
      if (b.do === 'cancel' && typeof b.tool === 'string') return { ok: toolUpdates.cancel(b.tool) };
      if (b.do === 'later' && typeof b.tool === 'string') return { ok: toolUpdates.later(b.tool) };
      throw new Failure(400, 'Say check, or apply with a tool name.');
    },
    'POST /v1/voice': async (req, q) => {
      if (!/^audio\//.test(req.headers['content-type'] || '')) throw new Failure(415, 'Send the recording as audio.');
      const audio = await body(req, MAX_AUDIO);
      if (!audio.length) throw new Failure(400, 'The recording is empty.');
      return thinking.voice(audio, q.get('agent'));
    },
  };

  // webDir is resolved alongside the Telegram setup above.
  let browser; // Crew Browser
  server = https.createServer({ ...config.tls, minVersion: 'TLSv1.2' }, async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const extraHeaders = {};
    const reply = (status, data) => {
      if (res.destroyed) return;
      const bytes = Buffer.isBuffer(data?.data);
      res.writeHead(status, {
        'Content-Type': bytes ? data.type : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        ...(bytes ? { 'Content-Security-Policy': "sandbox; default-src 'none'" } : {}),
        ...(data?.download ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(data.download)}` } : {}),
        ...extraHeaders,
      });
      res.end(bytes ? data.data : JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, 'https://crew.invalid');
      const name = `${req.method} ${url.pathname}`;
      if ((url.pathname === '/mini' || url.pathname.startsWith('/mini/') || url.pathname.startsWith('/v1/telegram/')) && hasTokenInQuery(url.searchParams)) {
        throw new Failure(400, 'Never put a token in an address.');
      }
      if (req.method === 'GET' && (url.pathname === '/mini' || url.pathname.startsWith('/mini/'))) {
        const asset = resolveMiniStatic(url.pathname, webDir);
        if (!asset) throw new Failure(404, 'There is nothing here.');
        res.writeHead(200, miniAppHeaders(asset.type, asset.isHtml));
        return fs.createReadStream(asset.file).pipe(res);
      }
      if (name === 'POST /v1/telegram/session') {
        const tg = tgConfig();
        const bodyData = await json(req, 16 * 1024);
        const made = tgSessions.exchange(bodyData.initData, tg?.token, { ownerId: tg?.ownerId });
        extraHeaders['Set-Cookie'] = made.cookie;
        return reply(200, { ok: true, expiresAt: made.expiresAt, session: made.token, user: made.user });
      }
      if (name === 'POST /v1/telegram/logout') {
        tgSessions.revoke(req);
        extraHeaders['Set-Cookie'] = tgSessions.clearCookieHeader();
        return reply(200, { ok: true });
      }
      if (name === 'GET /v1/telegram/tailscale') {
        const tg = tgConfig();
        const session = tgSessions.verify(req);
        if (!session) authorize(req);
        const status = await checkTailscaleServe({ port: server.address().port, ...(tg?.runTailscale ? { run: tg.runTailscale } : {}) });
        return reply(200, status);
      }
      let route;
      if (url.pathname.startsWith('/agent/')) {
        if (!loopback(req) || isProxiedRequest(req) || tgSessions.verify(req)) throw new Failure(403, 'Only agents on this Mac can use that.');
        agentCheck(req);
        route = agentRoutes[name];
      } else if (url.pathname.startsWith('/v1/machine/')) {
        if (tgSessions.verify(req)) throw new Failure(403, 'Telegram sessions may not open that.');
        machineCheck(req);
        route = machineRoutes[name];
      } else {
        const tgSession = tgSessions.verify(req);
        if (tgSession && !req.headers['x-crew-token']) {
          if (hasTokenInQuery(url.searchParams)) throw new Failure(400, 'Never put a token in an address.');
          if (!isPairedPhoneRoute(req.method, url.pathname)) throw new Failure(403, 'Do this in Crew on this PC.');
          req.tgSession = tgSession;
        } else {
          authorize(req);
        }
        if (!isLocalDirect(req) && !req.headers.origin) devices.seen(req);
        if (name === 'POST /v1/browser' && browser && loopback(req) && !req.headers.origin && !req.tgSession && !isProxiedRequest(req)) { // Crew Browser
          const { agent } = await json(req, 1024);
          return reply(200, browser.viewer(agent ? state.info(agent) : null));
        }
        extras.wake().catch(() => {}); // somebody is here: Chief joins the list when it is up (not waited for)
        // Good morning is for the person picking up a phone or watch, not for the desktop app on this Mac.
        if ((name === 'GET /v1/state' || name === 'GET /v1/chat') && !isLocalDirect(req)) extras.hello();
        route = routes[name] ?? extras.routes[name] ?? extras.rooms(name);
      }
      if (!route) throw new Failure(404, 'There is nothing here.');
      reply(200, await route(req, url.searchParams, gone.signal));
    } catch (e) {
      if (e instanceof Failure) {
        if (e.status >= 500) struggles.note({ kind: 'request', where: 'request', code: 'server_error' });
        return reply(e.status, { error: tidy(e.message), ...(e.code ? { code: e.code } : {}), ...(e.code === 'account_out' && e.better ? { better: e.better } : {}), ...(e.status === 413 && e.size ? { size: e.size } : {}) });
      }
      // Only the error's type: a message could hold private text.
      struggles.note({ kind: 'request', where: 'request', code: 'server_error' });
      console.error(`crew: request failed (${e?.name || 'error'} ${e?.code || ''})`);
      reply(500, { error: 'Something went wrong on the Mac.' });
    } finally {
      req.resume();
    }
  });

  const close = () => {
    relay?.stop?.();
    telegram.close();
    struggles.gatewayClose();
    const stopping = browser?.close(); // Crew Browser
    state.close();
    hands.close();
    attributor.close();
    extras.close();
    brain.close();
    phones?.closeAll();
    turns?.close();
    points?.close();
    holds?.close();
    updater?.close();
    actions.queue.close();
    deck.close?.();
    server.closeAllConnections();
    return Promise.all([stopping, new Promise((r) => server.close(r))]); // Crew Browser
  };
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, opts.host || config.env.CREW_HOST || '0.0.0.0', resolve);
  });
  if (process.platform === 'darwin') browser = await startBrowser().catch(() => null); // Crew Browser
  attach(server, { config, authorize, machineCheck, remotes });
  state.start();
  if (env.CREW_UPDATE_AUTO !== 'off') updater.start();
  if (fs.existsSync(path.join(config.dir, 'holds.json'))) holdOf().catch(() => {});
  if (fs.existsSync(path.join(config.dir, 'phone-chats.json'))) phoneOf().then((p) => p.revive()).catch(() => {});
  return { port: server.address().port, config, close, scanStats: teams.stats };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const app = await start();
    console.log(`Crew gateway on port ${app.port}\nCertificate ${app.config.fp}\nPair a device with: node gateway/pair.mjs`);
    const quit = () => app.close().finally(() => process.exit(0));
    process.on('SIGTERM', quit);
    process.on('SIGINT', quit);
  } catch (e) {
    console.error(`Crew gateway could not start: ${e.message}`);
    process.exit(1);
  }
}
