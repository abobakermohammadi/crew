#!/usr/bin/env node
// Crew helper for Windows. Connects OUT to the gateway on the Mac (docs/MACHINE.md) and serves the app on loopback only.
// Commands: chat, send, stop (only runs this helper started), close (health.mjs) and the fixed project
// commands of lib/projects/machine.mjs. There is no way to run anything else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCollector } from './collect.mjs';
import { crewDir, loadConfig, saveConfig } from './config.mjs';
import { serveApp, openWindow } from './app.mjs';
import { ownerConfig } from './protect.mjs';
import { claim, pipeName, requestOpen } from './instance.mjs';
import { createChat } from './lib/chat.mjs';
import { createUsage, usageReport } from './lib/usage.mjs';
import { createHealth } from './health.mjs';
import { createLog, startupLog } from './log.mjs';
import { COMMANDS, createMachine } from './lib/projects/machine.mjs';
import { modeFlags } from './lib/projects/modes.mjs';
import { createClient } from './net.mjs';
import { tray } from './tray.mjs';
import { screenHost } from './screen.mjs';
import { createSender, resolveCli } from './send.mjs';
import { endServer, aloneMark, keepServer, localPairing, serverEnv, serverFile } from './alone.mjs';

const MAX_BODY = 500 * 1024;
const FORGET_CHAT_MS = 5 * 60_000;

export function createHelper({ config, home = os.homedir(), env = process.env, log = () => {}, sender = createSender({ env }), listProcesses, timing = {}, dir = crewDir(env), projects = {}, nativeScreen, health = createHealth({ env, home, dir }),
  screenStore = { read: () => config.screen, write: (screen) => { config.screen = screen; } } }) {
  const t = { screenMs: 60_000, usageStartMs: 60_000, usageMs: 30 * 60_000, backoffMs: 2000, maxBackoffMs: 60_000, wait: 25, healthMs: 10_000, ...timing };
  const client = createClient(config);
  const screen = screenHost({ config, client, native: nativeScreen, policy: () => screenStore.read() });
  let syncTimer;
  // Tells the Mac which apps this PC trusts, and drops the ones the owner removed there. The answer
  // can only take permission away: adding a device needs a person at this PC.
  async function syncViewers(again = true) {
    try {
      const record = screenStore.read();
      if (!record) return;
      const r = await client.request('POST', '/v1/screen/windows/viewers', { name: config.name, trusted: record.viewers.map((v) => v.pub) }, 3000);
      const viewers = record.viewers.filter((v) => !r.removed?.includes(v.pub));
      if (viewers.length === record.viewers.length) return;
      screenStore.write({ ...record, viewers });
      log('a screen viewer was removed');
      if (again) await syncViewers(false);
    } catch (e) {
      log(`screen list not checked ${e?.status || e?.code || e?.name || ''}`);
    }
  }
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  let next = 30;
  // PowerShell costs real CPU to start, so it runs far less often while nobody is watching.
  const collector = createCollector({ home, env, sender, listProcesses, processMs: () => (next < 10 ? 15_000 : 180_000) });
  const seen = new Set(); // command ids: none is ever run twice
  let chat = null;
  let chatTimer;
  let stopped = false;
  const sleepers = new Set();
  let wakeReport = () => {};

  const sleep = (ms) => new Promise((resolve) => {
    const done = () => (clearTimeout(timer), sleepers.delete(done), resolve());
    const timer = setTimeout(done, ms);
    sleepers.add(done);
  });

  // Built when someone first looks at a chat and dropped after, to give the memory back.
  function chats() {
    clearTimeout(chatTimer);
    chatTimer = setTimeout(() => (chat = null), FORGET_CHAT_MS);
    chatTimer.unref?.();
    const of = (id) => collector.info(id);
    chat ??= createChat({
      home,
      tidy: collector.tidy,
      state: {
        current: async () => {},
        touch() {},
        runStream: () => null,
        watch: () => () => {},
        info: (id) => {
          const s = of(id);
          return s && { source: s.worker ? 'worker' : 'deck', local: true, file: s.file, tool: s.file ? s.tool : 'Antigravity', sessionId: null };
        },
        agent: (id) => {
          const s = of(id);
          return { id, state: sender.running(id) ? 'working' : s.state, at: s.at, model: s.model, doing: collector.tidy(s.doing || '') };
        },
      },
    });
    return chat;
  }

  // Token counts: worked out now and then, in the background, and sent with the next report.
  let usage = null;
  let counted = null; // numbers waiting to be sent
  let counting = false;
  let countAt = Date.now() + t.usageStartMs;
  function count() {
    if (counting || Date.now() < countAt) return;
    counting = true;
    usage ??= createUsage({ home, dir: config.dir || crewDir(env), env });
    usage.scan().then(() => {
      let days = 120;
      do counted = usageReport(usage.days(), days);
      while ((days = Math.floor(days / 2)) && Buffer.byteLength(JSON.stringify(counted)) > MAX_BODY - 100_000);
    }).catch((e) => log(`usage failed ${e?.code || e?.name || ''}`)).finally(() => ((counting = false), (countAt = Date.now() + t.usageMs)));
  }

  // Read only while someone is watching, and off the report's path: PowerShell must not delay it.
  let vitals = null;
  let vitalsAt = 0;
  let vitalsRunning = false;
  function sample() {
    if (next >= 10) return void (vitals = null);
    if (vitalsRunning || Date.now() - vitalsAt < t.healthMs) return;
    vitalsRunning = true;
    vitalsAt = Date.now();
    health.read().then((v) => (vitals = v), () => ((vitals = null), log('health not readable'))).finally(() => (vitalsRunning = false));
  }

  async function close(c) {
    if (typeof c.target !== 'string') return { ok: false, error: 'Which one?' };
    try {
      const out = await health.close(c.target, c.force === true);
      vitalsAt = 0; // look again soon
      return { ok: true, ...out };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  // Loaded only when the projects screen is first used.
  let machine = null;
  const projectsHere = () => (machine ??= createMachine({
    home, env, dir, sessions: async () => collector.list(), resolveCli: (name) => resolveCli(name, { env }), ...projects,
  }));
  let tellsProgress = true; // until a gateway says it does not take progress

  /** A project command takes up to minutes. It runs beside the command loop and tells its steps as it goes. */
  async function project(c) {
    const { id, type, ...fields } = c;
    const lines = [];
    const line = (text, status = 'ok') => {
      const told = { text: String(text).slice(0, 200), status };
      lines.push(told);
      if (!tellsProgress) return;
      client.request('POST', '/v1/machine/progress', { name: config.name, id, ...told }, 8000).catch((e) => e?.status === 404 && (tellsProgress = false));
    };
    try {
      return { ok: true, result: await projectsHere().run(type, fields, line), lines: lines.slice(0, 40) };
    } catch (e) {
      log(`project error ${e?.status || e?.code || e?.name || 'unknown'}`);
      // Only the engine's own sentences leave this PC.
      return { ok: false, error: e?.status ? e.message : 'This PC could not do that.', ambiguous: e?.ambiguous === true };
    }
  }

  async function run(c) {
    if (Object.hasOwn(COMMANDS, c.type)) return project(c);
    if (c.type === 'screen') return await syncViewers(), screen.start(c);
    if (c.type === 'close') return close(c);
    if (c.type !== 'chat' && c.type !== 'send' && c.type !== 'stop') return { ok: false, error: 'This PC does not do that.' };
    const session = typeof c.session === 'string' ? collector.info(c.session) : null;
    if (!session) return { ok: false, error: 'That agent is not there any more.' };
    if (c.type === 'chat') {
      const out = await chats().read({ agent: c.session, limit: c.limit });
      return { ok: true, messages: out.messages, ...(out.live ? { live: out.live } : {}) };
    }
    if (c.type === 'stop') return sender.stop(c.session);
    if (session.parent || session.worker) return { ok: false, error: 'This is a worker. Talk to its lead instead.' };
    if (!session.canSend && !sender.running(c.session)) return { ok: false, error: 'This agent cannot be messaged right now.' };
    // A model, effort or permission mode chosen for this session goes along.
    const harness = { 'Claude Code': 'claude', Codex: 'codex' }[session.tool];
    const mode = harness ? projectsHere().modeFor(session.id) : undefined;
    const choice = harness ? [...projectsHere().resumeArgs(session.id, session.tool), ...(mode ? modeFlags(harness, mode) : [])] : [];
    return sender.send({ tool: session.tool, sessionId: session.id, cwd: session.cwd, ...(choice.length ? { choice } : {}) }, c.text, c.requestId);
  }

  async function command(c) {
    if (!c || typeof c.id !== 'string' || seen.has(c.id)) return;
    seen.add(c.id);
    if (seen.size > 1000) seen.delete(seen.values().next().value);
    let out;
    try {
      out = await run(c);
    } catch (e) {
      // After a send has started we cannot know what happened.
      out = c.type === 'send' ? { ok: false, ambiguous: true } : { ok: false, error: 'This PC could not do that.' };
      log(`command error ${e?.code || e?.name || 'unknown'}`);
    }
    const type = ['chat', 'send', 'stop', 'close', 'screen'].includes(c.type) || Object.hasOwn(COMMANDS, c.type) ? c.type : 'unknown';
    log(`command ${type} ${out.ok ? 'ok' : 'failed'}`);
    const body = { name: config.name, id: c.id, ...out };
    while (body.messages?.length > 1 && Buffer.byteLength(JSON.stringify(body)) > MAX_BODY) body.messages = body.messages.slice(Math.ceil(body.messages.length / 4));
    try {
      await client.request('POST', '/v1/machine/result', body, 8000);
    } catch (e) {
      log(`result not delivered ${e?.status || e?.code || 'error'}`);
    }
    if (type !== 'chat') wakeReport();
  }

  function failure(what, e, state) {
    const code = String(e?.status || e?.code || e?.name || 'error');
    if (state.code !== code) log(`${what} failing: ${code}`); // once, not on every try
    state.code = code;
    // A wrong token or a clashing name will not fix itself; hammering would get the address blocked.
    state.delay = [401, 409, 429].includes(e?.status) ? t.maxBackoffMs : Math.min((state.delay || t.backoffMs / 2) * 2, t.maxBackoffMs);
    return state.delay * (0.8 + Math.random() * 0.4);
  }
  const recovered = (what, state) => {
    if (state.code) log(`${what} working again`);
    state.code = state.delay = undefined;
  };

  async function report() {
    let sessions = await collector.collect();
    // Full access is shown on the owner's devices all the time. Looked up only once projects were ever used.
    if (fs.existsSync(path.join(dir, 'projects'))) sessions = sessions.map((s) => (projectsHere().modeFor(s.id) === 'full' ? { ...s, mode: 'full' } : s));
    sample();
    count();
    const sending = counted;
    const r = await client.request('POST', '/v1/machine/report', { name: config.name, platform, sessions, ...(screen.mode && { screen: screen.mode }), ...(vitals && next < 10 ? { health: vitals } : {}), ...(sending ? { usage: sending } : {}) });
    if (counted === sending) counted = null;
    next = Math.min(Math.max(Number(r.next) || 30, 2), 60);
    return next;
  }

  async function reportLoop(first) {
    const state = {};
    while (!stopped) {
      let ms;
      try {
        ms = (await report()) * 1000;
        recovered('report', state);
        first();
      } catch (e) {
        ms = failure('report', e, state);
      }
      if (stopped) break;
      await new Promise((resolve) => {
        const done = () => resolve();
        wakeReport = done;
        sleep(ms).then(done);
      });
    }
  }

  async function commandLoop() {
    const state = {};
    const route = `/v1/machine/commands?name=${encodeURIComponent(config.name)}&wait=${t.wait}`;
    while (!stopped) {
      try {
        const r = await client.request('GET', route, undefined, (t.wait + 15) * 1000);
        recovered('commands', state);
        for (const c of Array.isArray(r.commands) ? r.commands : []) command(c);
        await sleep(20);
      } catch (e) {
        if (!stopped) await sleep(failure('commands', e, state));
      }
    }
  }

  return {
    report,
    command,
    start() {
      let begin;
      const first = new Promise((resolve) => (begin = resolve)); // no commands before the gateway knows our sessions
      reportLoop(begin);
      first.then(commandLoop);
      first.then(() => {
        if (stopped) return;
        syncViewers();
        syncTimer = setInterval(syncViewers, t.screenMs);
        syncTimer.unref?.();
      });
      return first;
    },
    stop() {
      stopped = true;
      clearTimeout(chatTimer);
      clearInterval(syncTimer);
      for (const done of [...sleepers]) done();
      screen.stop();
      client.close();
    },
  };
}

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)) {
  const dir = crewDir();
  const log = createLog(dir);
  const step = startupLog(dir);
  const alone = fs.existsSync(aloneMark(dir));
  const testing = process.send && process.argv.includes('--test-window');
  const track = child => {
    if (!testing || !child.pid) return;
    process.send({ pid: child.pid });
    child.once('exit', () => { if (process.connected) process.send({ exited: child.pid }); });
  };
  const browsers = new Set();
  let helper, app, server, icon, stopping = false;
  const open = async () => {
    if (stopping) return;
    try {
      app ??= serveApp({ dir, alone, config: alone ? null : ownerConfig(dir), log: step });
      const window = await app;
      if (stopping) return;
      step('window requested');
      const url = window.address();
      // The installed smoke test takes the one-use link over its private parent channel.
      if (testing) process.send({ url });
      else openWindow(url, dir, process.env, child => {
        browsers.add(child);
        child.once('close', () => browsers.delete(child));
      });
    } catch {
      app = null;
      step('window failed');
    }
  };
  const show = process.argv.includes('--open');
  step('helper starting');
  const only = await claim(pipeName(dir), async () => {
    if (stopping) return;
    stopping = true;
    step('stop requested');
    const force = () => {
      step('forced exit');
      for (const child of browsers) try { child.kill('SIGKILL'); } catch {}
      process.exit(1);
    };
    setTimeout(force, 6500);
    const gateway = server?.stop().catch(() => false);
    const windows = [...browsers].map(child => endServer(child));
    const trayExit = icon?.();
    helper?.stop();
    app?.then(window => window.close()).catch(() => {});
    await Promise.allSettled([...windows, trayExit]);
    if ((await gateway) === false) return force();
    step('stopped');
    process.exit(0);
  }, open);
  if (!only) {
    step('pipe unavailable');
    if (show) await requestOpen(pipeName(dir));
  } else {
    process.on('uncaughtException', () => step('unexpected error'));
    process.on('unhandledRejection', () => step('unexpected rejection'));
    step('pipe ready');
    if (show) open();
    if (alone) {
      // Listen before launching the gateway, even when the shortcut opens us later.
      app ??= serveApp({ dir, alone, config: null, log: step });
      const window = await app;
      step('window listening');
      if (!stopping) {
        const file = serverFile(dir);
        if (!file) step('gateway missing');
        else server = keepServer({ file, track, env: () => serverEnv(dir), log: step, ready: port => {
          const config = localPairing(dir, port);
          if (!config) return step('gateway pairing missing');
          window.connect(config);
          try { fs.writeFileSync(path.join(dir, 'connected.pid'), String(process.pid)); } catch {}
          step('gateway ready');
          if (!icon && process.platform === 'win32') {
            const client = createClient(config, { owner: true });
            icon = tray({ open, track, read: async () => JSON.parse((await client.request('GET', '/v1/state', undefined, 15_000)).data) });
          }
        } });
      }
    } else if (fs.existsSync(path.join(dir, 'config.json'))) {
      const config = loadConfig(dir);
      const screenStore = {
        read: () => loadConfig(dir).screen,
        write: (screen) => saveConfig(dir, { ...loadConfig(dir), screen }),
      };
      helper = createHelper({ config, log, screenStore });
      helper.start().then(() => {
        try { fs.writeFileSync(path.join(dir, 'connected.pid'), String(process.pid)); } catch {}
      });
    }
  }
}
