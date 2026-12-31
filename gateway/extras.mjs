// The parts written beside the gateway: projects (gateway/projects) and Chief (chief/).
// Each is loaded once its README is there; if it is missing or fails, the gateway works without it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Failure } from './errors.mjs';
import { createAttachments, decode, MAX_ATTACHED } from './attach.mjs';
import { identify } from './images.mjs';
import { createRoomsGateway } from './rooms.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PARTS = {
  projects: { readme: path.join(here, 'projects', 'README.md'), module: './projects/index.mjs' },
  chief: {
    readme: path.join(here, '..', 'chief', 'README.md'),
    module: '../chief/chief.mjs', config: '../chief/config.mjs',
  },
};
const MAX_MEDIA = 50 * 1024 * 1024;
// Antigravity is only ever used when picked by hand: its deny rules are unproven and it is expensive.
const MANUAL_ONLY = 'antigravity';

/** ~/.config/crew/gateway.json: {"chief": false} turns Chief off; "resting": {"codex": "why"} ({} for none). */
export function switches(config) {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(config.dir, 'gateway.json'), 'utf8'));
  } catch {}
  return {
    chief: config.env.CREW_CHIEF ? config.env.CREW_CHIEF !== 'off' : file.chief !== false,
    defaultRest: !(file.resting && typeof file.resting === 'object'),
    resting: file.resting && typeof file.resting === 'object' ? file.resting : { codex: 'Resting: out of credits.' },
  };
}

async function load(name, given) {
  if (given !== undefined) return given; // tests hand in their own
  const part = PARTS[name];
  if (!fs.existsSync(part.readme)) return null;
  try {
    const module = await import(part.module);
    return part.config ? { ...module, ...(await import(part.config)) } : module;
  } catch (e) {
    console.error(`crew: ${name} could not be loaded (${e?.code || e?.name || 'error'})`);
    return null;
  }
}

// Their errors carry a status and a sentence; anything else stays private.
const ours = (e) => (e instanceof Failure || !Number.isInteger(e?.status) ? e : new Failure(e.status, e.message, { ambiguous: e.ambiguous === true }));
const guarded = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (e) {
    throw ours(e);
  }
};

/**
 * The Telegram locker, only when all three are there: the key this computer made, a bot token and a channel.
 * ~/.config/crew/chief.json: "locker": {"chat": <channel id>, "token": <bot token, default the Chief bot's>}.
 */
async function openLocker(config, settings, create) {
  const keyFile = path.join(config.dir, 'locker.key');
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(config.dir, 'chief.json'), 'utf8'));
  } catch {}
  const chat = file.locker?.chat;
  const token = file.locker?.token || file.telegram?.token;
  if (!chat || !token || !fs.existsSync(keyFile)) return undefined;
  try {
    const createLocker = create ?? (await import('../locker/locker.mjs')).createLocker;
    const data = settings.dataDir || path.join(config.dir, 'chief');
    return createLocker({ token, chat, keyFile, indexDir: path.join(data, 'locker-index'), stateDir: path.join(config.dir, 'locker-state') });
  } catch (e) {
    console.error(`crew: the locker could not be opened (${e?.code || e?.name || 'error'})`);
    return undefined;
  }
}

/** A recording, picture or video goes to disk as it arrives, never all into memory. */
function save(req, file) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file, { mode: 0o600, flags: 'wx' });
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > MAX_MEDIA) return size > 2 * MAX_MEDIA ? req.destroy() : undefined;
      if (!out.write(d)) req.pause(), out.once('drain', () => req.resume());
    });
    req.on('end', () => out.end(() => (size > MAX_MEDIA ? reject(new Failure(413, 'That file is too big.')) : resolve(size))));
    req.on('error', () => (out.destroy(), reject(new Failure(400, 'The upload broke off.'))));
    req.on('close', () => !req.complete && (out.destroy(), reject(new Failure(400, 'The upload broke off.'))));
  });
}

export async function createExtras({ ownApp, modules = {}, config, state, actions, chat, feed, remotes, brain, push, tidy, machineName, json, seconds, limits, health, tickMs = 60_000, projectsOptions = {} }) {
  const on = switches(config);
  const projectsModule = await load('projects', modules.projects);
  // Chief costs memory, so at rest it is not loaded: the first request from a phone (or push, or Telegram) wakes it.
  const chiefThere = on.chief && (modules.chief !== undefined ? !!modules.chief : fs.existsSync(PARTS.chief.readme));
  const routes = {};
  let chief = null;
  let manualTelegram = false;
  let projects = null;
  let timer = null;
  const mediaDone = new Map(); // requestId -> {at, promise}
  let waking = null, lastLimits = null;
  let closed = false;

  const resting = (id) => (typeof on.resting[id] === 'string' ? on.resting[id] : null);
  // An explicit operator pause always wins over live capacity.
  const room = async place => (!place || place === 'mac') && on.defaultRest && projects?.accounts &&
    (await projects.accounts()).accounts.some(a => a.tool === 'codex' && (a.state === 'ok' || a.state === 'low'));
  const paused = (id, available) => id === 'codex' && available ? null : resting(id);
  let lastRoom = false; // the last answer of room(), for when it is slow
  let lastApi = []; // Chief's API-key entries, the last time they were asked
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

  // crew-plugins hook. Only the launch and route adapters at rest.
  const plugins = await (await import('./plugin-hooks.mjs')).pluginHooks({
    config, state, actions, push, routes, json, projectsOptions, deps: modules.plugins,
  });

  try {
    if (projectsModule) {
      projects = projectsModule.createProjects({
        dir: config.dir,
        home: config.home,
        env: config.env,
        machineName: () => machineName,
        remotes,
        sessions: async () => (await state.current(), state.sessions()),
        // Right after a start: read what Crew just started, then look again.
        refresh: async () => {
          await readRuns();
          await state.refresh();
          state.changed(true);
        },
        conversation: (agent) => chat.messages(agent, 20),
        pause: (agent) => actions.stop({ agent }),
        restingUntil: (harness) => chief?.status?.().find((p) => p.name === harness)?.restingUntil,
        ...plugins.options,
      });
      for (const [name, handler] of Object.entries(projects.routes({ json, seconds }))) routes[name] = guarded(handler);
    }
  } catch (e) {
    console.error(`crew: projects could not start (${e?.name || 'error'})`);
    projects = null;
  }

  async function startChief() {
    const chiefModule = await load('chief', modules.chief);
    if (!chiefModule || closed) return null;
    try {
      let settings = { env: config.env, configDir: config.dir };
      if (chiefModule.loadChiefConfig) {
        settings = chiefModule.loadChiefConfig(settings);
        manualTelegram = !!settings.telegram;
        const order = settings.order.filter((n) => n !== MANUAL_ONLY);
        settings.order = order.length ? order : ['claude', 'codex'];
      }
      const locker = await openLocker(config, settings, modules.createLocker);
      chief = chiefModule.createChief({
        config: settings,
        ...(locker ? { locker } : {}),
        gateway: {
          state: () => state.current(),
          send: (message) => actions.send({ ...message, forwarded: true }),
          ownerMessages: actions.ownerMessages,
          chat: (query) => chat.read(query),
          feed: (query) => feed.page(query),
          // What is left of every tool and account, for "usage". Names are masked already; no sign-in leaves here.
          usage: async () => {
            const [l, a] = await Promise.all([Promise.resolve(limits?.()).catch(() => null), Promise.resolve(projects?.accounts?.()).catch(() => null)]);
            return l || a ? { tools: l?.tools || [], accounts: a?.accounts || [] } : null;
          },
          // The listed projects, for a file the owner asks for on Telegram.
          folders: async () => {
            const [{ createDiscovery }, { createGit }] = await Promise.all([import('./projects/discover.mjs'), import('./projects/git.mjs')]);
            return (await createDiscovery({ home: config.home, git: createGit({ env: config.env }) }).find()).map((r) => r.main);
          },
        },
        crewDir: config.dir,
        // Speech in voice notes and videos is heard by the Mac's own engine.
        transcribe: async (file) => (await brain.call('transcribe', { path: file, hints: [] }, { timeout: 300_000 })).text || '',
        // Chief's words are chat text, so none of them go through Apple.
        notify: () => push.tell('Chief', 'Chief has something for you', { agent: 'chief' }),
        ...modules.chiefDeps,
      });
      if (lastLimits) await chief.onLimits?.(lastLimits);
      state.pin(() => chief.agent());
      chief.onReply?.(() => state.changed());
      timer = setInterval(() => Promise.resolve(chief.tick()).catch(() => {}), tickMs);
      timer.unref();
    } catch (e) {
      console.error(`crew: Chief could not start (${e?.name || 'error'})`);
    }
    return chief;
  }
  const wake = () => (chiefThere ? (waking ??= startChief()) : Promise.resolve(null));
  const awake = async () => {
    const c = await wake();
    if (!c) throw new Failure(404, 'Chief is not available.');
    return c;
  };

  const pictureNotes = [];
  if (chiefThere) {
    // Everything below sits under /v1, which only the owner's token opens: never agents or machines.
    routes['GET /v1/chief/memory'] = guarded(async () => (await awake()).memory.list());
    routes['POST /v1/chief/memory'] = guarded(async req => {
      const input = await json(req, 4096);
      return (await awake()).memory.change(input);
    });
    routes['GET /v1/chief/journal'] = guarded(async () => ({ lines: (await awake()).journal().map((l) => ({ ...l, text: tidy(l.text) })) }));
    routes['POST /v1/chief/action'] = guarded(async (req) => {
      const r = await (await awake()).actions.run((await json(req)).id);
      state.changed();
      return r;
    });
    // One id, one go at the file: a retry hears the first answer, as with send.
    function once(requestId, work) {
      if (typeof requestId !== 'string' || !/^[\w-]{8,64}$/.test(requestId)) throw new Failure(400, 'A request id is needed.');
      for (const [k, v] of mediaDone) if (Date.now() - v.at > 24 * 3600_000 || mediaDone.size > 500) mediaDone.delete(k);
      const old = mediaDone.get(requestId);
      if (old) return old.promise;
      const entry = { at: Date.now() };
      entry.promise = Promise.resolve().then(work);
      mediaDone.set(requestId, entry);
      entry.promise.catch((e) => !e?.ambiguous && mediaDone.get(requestId) === entry && mediaDone.delete(requestId));
      return entry.promise;
    }
    async function takeFile(req, q, type) {
      if (!/^(video|audio|image)\//.test(type)) throw new Failure(415, 'Send a video, a picture or a recording.');
      const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'crew-chief-'));
      const file = path.join(dir, `media.${type.split('/')[1].replace(/\W/g, '').slice(0, 8) || 'bin'}`);
      const drop = () => fs.promises.rm(dir, { recursive: true, force: true });
      try {
        if (!(await save(req, file))) throw new Failure(400, 'The file is empty.');
        const r = await chief.media({ file, type, text: String(q.get('text') || '').slice(0, 2000), forwarded: q.get('forwarded') === '1', voice: q.get('voice') === '1' });
        Promise.resolve(chief.idle?.()).finally(drop).catch(() => {});
        return r;
      } catch (e) {
        await drop();
        throw e;
      }
    }
    routes['POST /v1/chief/media'] = guarded(async (req, q) => {
      await awake();
      const type = String(req.headers['content-type'] || '').split(';')[0];
      if (type === 'application/json') {
        const b = await json(req, Math.ceil(MAX_ATTACHED * 4 / 3) + 1024 * 1024);
        if (b.picture) return once(b.requestId, async () => {
          const [image] = decode([b.picture]);
          if (!image.image || typeof b.text !== 'string' || b.text.length > 8000) throw new Failure(400, 'Check the picture and note.');
          const [saved] = createAttachments(config.dir).save('note-' + b.requestId.slice(0, 59), [image]);
          const at = Date.now();
          const answer = await chief.media({ file: saved.path, type: identify(image.data).type, text: b.text });
          pictureNotes.push({ id: 'note-' + b.requestId, at, role: 'you', text: b.text, attached: [saved.path] });
          if (pictureNotes.length > 100) pictureNotes.shift();
          return answer;
        });
        if (typeof b.url !== 'string' || !/^https?:\/\//i.test(b.url)) throw new Failure(400, 'Send a web address.');
        return once(b.requestId ?? q.get('requestId'), () => chief.media({ url: b.url, text: String(b.text || '').slice(0, 2000), forwarded: b.forwarded === true }));
      }
      const requestId = q.get('requestId');
      const repeat = mediaDone.has(requestId);
      const answer = once(requestId, () => takeFile(req, q, type));
      if (repeat) req.resume(); // the file is already here
      return answer;
    });

    // Reminders and Telegram work with no phone open.
    if (push.wanted() || fs.existsSync(path.join(config.dir, 'chief.json'))) await wake();
  }

  // The picker, with what each account can really do right now.
  if (projects || chiefThere) {
    const fromProjects = routes['GET /v1/harnesses'];
    routes['GET /v1/harnesses'] = guarded(async (req, q, signal) => {
      // With the projects engine, Chief starts behind the answer; without it, Chief is the only source and is awaited.
      if (fromProjects) wake().catch(() => {});
      else await wake();
      const got = fromProjects ? await fromProjects(req, q, signal) : null;
      let list = got ? got.harnesses : await chief.listHarnesses();
      // Chief may also use an API key, which only it knows about. Asked with a short wait; the last answer is kept.
      if (fromProjects && chief) {
        const fresh = await Promise.race([chief.listHarnesses().then((l) => l.filter((h) => h.id === 'api')).catch(() => []), pause(300).then(() => null)]);
        if (fresh) lastApi = fresh;
        list = [...list, ...lastApi];
      }
      // The room check asks the accounts; a slow answer is not waited for, the last one is used.
      const available = await Promise.race([room(q.get('place')).then((v) => (lastRoom = !!v)), pause(300).then(() => lastRoom)]);
      return { harnesses: list.map(h => paused(h.id, available) ? { ...h, ready:false, why:resting(h.id) }
        : available && h.id === 'codex' ? { ...h, restingUntil: undefined } : h), ...(got?.looking ? { looking: true } : {}) };
    });
    const options = routes['GET /v1/projects/options'];
    if (options) {
      routes['GET /v1/projects/options'] = guarded(async (req, q, signal) => {
        const out = await options(req, q, signal);
        const available = await room('mac');
        return {
          ...out,
          places: (out.places || []).map((p) => {
            const agents = p.agents.filter((id) => !paused(id, p.place === 'mac' && available));
            return p.ok && !agents.length ? { place: p.place, ok: false, why: resting(p.agents[0]) || 'Nothing is ready there.', agents } : { ...p, agents };
          }),
        };
      });
      routes['POST /v1/projects/start'] = guarded(async (req) => {
        const body = await json(req);
        const why = paused(body.harness, body.harness === 'codex' && await room(body.place));
        if (why) throw new Failure(409, why);
        return projects.start(body);
      });
    }
    routes['POST /v1/session/config'] = guarded(async (req) => {
      const body = await json(req);
      if (body.agent === 'chief') {
        (await awake()).config({ harness: body.harness, model: body.model, effort: body.effort, scope: body.scope });
        state.changed();
        return { ok: true };
      }
      if (!projects) throw new Failure(503, 'Changing the model is not available for this session.');
      return projects.setSessionConfig(body);
    });
  }

  const rooms = createRoomsGateway({
    config, projects, remotes, limits, health, overrides: projects ? plugins.wrap(projects) : {},
    paused: (h) => (on.defaultRest ? null : resting(h)), // only a pause the owner set by hand
    notify: (n) => push.tell('Rooms', n.resumeAt ? 'A room is resting. It goes on by itself.' : n.text),
  });
  const roomRoute = rooms.routes({ json, seconds, ownApp });

  const face = {
    send: guarded((m) => chief.send(m)),
    useTelegram: (telegram) => manualTelegram ? false : chief.useTelegram(telegram),
    chat: guarded(async q => {
      const out = await chief.chat(q);
      if (!pictureNotes.length) return out;
      return { ...out, messages: [...out.messages, ...pictureNotes].sort((a,b) => (a.at ?? Date.now()) - (b.at ?? Date.now())).slice(-q.limit) };
    }),
    stop: () => chief.stop(),
  };
  // Read in the background, since the engine is loaded on demand.
  let runs = [];
  const readRuns = () => Promise.resolve(projects?.runs?.()).then((r) => (runs = r || []), () => {});
  const runTimer = setInterval(() => fs.existsSync(path.join(config.dir, 'projects', 'runs')) && readRuns(), 5000);
  runTimer.unref();
  if (fs.existsSync(path.join(config.dir, 'projects', 'runs'))) await readRuns();

  return {
    routes,
    projects,
    rooms: (name) => roomRoute(name),
    wake,
    // What Crew started itself (run records on disk); empty until the projects engine has ever run.
    runs: () => (fs.existsSync(path.join(config.dir, 'projects', 'runs')) ? runs : []),
    // Chief's good-morning card: it decides itself whether one is due (cheaply, once a day).
    hello: () => wake().then(() => chief?.hello?.()).catch(() => {}),
    resting: () => chief?.status?.() || [],
    // Chief says it once per window at 80%, if it has somewhere to take it.
    onLimits(value) {
      lastLimits = value;
      return Promise.resolve(chief?.onLimits?.(value)).catch(() => {});
    },
    get loaded() {
      return { projects: !!projects, chief: !!chief };
    },
    get chief() {
      return chief && face;
    },
    telegramHand: () => manualTelegram,
    onState: (snapshot) => chief && Promise.resolve().then(() => chief.onState?.(snapshot)).catch(() => {}),
    close() {
      closed = true;
      clearInterval(timer);
      clearInterval(runTimer);
      chief?.close();
      plugins.close();
      rooms.close();
    },
  };
}
