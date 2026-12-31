// Crew on this PC by itself: the server runs here, only for this PC, and is started again if it ends.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { endTree } from './lib/projects/cli.mjs';

export const PORT = 3300;
export const aloneMark = (dir) => path.join(dir, 'alone.json');

/** The server's own program: beside the installed app, or in the checkout when run from there. */
export function serverFile(dir, here = import.meta.dirname) {
  return [path.join(dir, 'server', 'gateway', 'server.mjs'), path.join(here, '..', 'gateway', 'server.mjs')].find((f) => fs.existsSync(f));
}

/** This PC only, its own data folder, and the tools' usual folders: a program started with Windows has a short PATH. */
export function serverEnv(dir, env = process.env, node = process.execPath) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const tools = [path.dirname(node), env.APPDATA && path.join(env.APPDATA, 'npm'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'agy', 'bin'), env.ProgramFiles && path.join(env.ProgramFiles, 'Git', 'cmd')].filter(Boolean);
  return { ...env, [key]: [...tools, env[key]].filter(Boolean).join(path.delimiter), CREW_ALONE: '1', CREW_CONFIG_DIR: path.join(dir, 'data'), // This PC only, until the owner lets phones in from the app.
    CREW_HOST: fs.existsSync(path.join(dir, 'data', 'network.on')) ? '0.0.0.0' : '127.0.0.1', CREW_PORT: String(env.CREW_PORT ?? PORT) };
}

/** What the app needs to talk to the server here, once the server has made it. Null until then. */
export function localPairing(dir, port = PORT) {
  try {
    const data = path.join(dir, 'data');
    const token = fs.readFileSync(path.join(data, 'token'), 'utf8').trim();
    const cert = new crypto.X509Certificate(fs.readFileSync(path.join(data, 'cert.pem')));
    return { urls: [`https://127.0.0.1:${port}`], token, fp: crypto.createHash('sha256').update(cert.raw).digest('hex'), name: 'This PC' };
  } catch {
    return null;
  }
}

/** Ends a program and all it started; true once it is really gone. */
export const endServer = (child, platform = process.platform) => (platform === 'win32' ? endTree(child, { commandTimeout: 1800, wait: 800 }) : Promise.resolve(child.kill()));

/** `ready(port)` each time it has started; `stop()` ends it for good. */
export function keepServer({ file, env, track = () => {}, log = () => {}, ready = () => {}, waits = [1000, 2000, 5000, 15_000, 30_000], start = spawn, end = endServer, wait = 4800 }) {
  let child, timer, stopped = false, tries = 0;
  const run = () => {
    const began = Date.now();
    let said = '';
    child = start(process.execPath, ['--max-old-space-size=192', file], { env: typeof env === 'function' ? env() : env, cwd: path.dirname(file), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    track(child);
    log('gateway started');
    child.stderr?.resume?.();
    child.stdout?.on('data', (d) => {
      said = (said + d).slice(-400);
      const port = /on port (\d+)/.exec(said);
      if (port && !stopped) {
        said = '';
        ready(Number(port[1]));
      }
    });
    let gone = false;
    const again = () => {
      if (gone || stopped) return;
      gone = true;
      if (Date.now() - began > 60_000) tries = 0;
      const wait = waits[Math.min(tries++, waits.length - 1)];
      log('gateway restarting');
      timer = setTimeout(run, wait);
    };
    child.once('exit', again).once('error', again);
  };
  run();
  return {
    /** Resolves true once the server is gone, so its files can be replaced; false if Windows would not end it. */
    async stop() {
      stopped = true;
      clearTimeout(timer);
      const one = child;
      if (!one || one.exitCode !== null || one.signalCode !== null) return release(one);
      let done;
      const exited = new Promise((resolve) => (done = resolve));
      one.once('exit', () => done(true));
      // Bound the command itself too. CIM and taskkill can both stall.
      const limit = setTimeout(() => {
        log('forcing gateway exit');
        try { one.kill('SIGKILL'); } catch {}
        fallback = setTimeout(() => done(false), 700);
      }, wait);
      let fallback;
      Promise.resolve().then(() => end(one)).catch(() => log('gateway stop failed'));
      const gone = await exited;
      clearTimeout(limit);
      clearTimeout(fallback);
      if (gone) release(one);
      return gone;
    },
  };
}
/** Nothing of a server that ended may keep Node waiting. */
function release(child) {
  child?.stdout?.destroy();
  child?.stderr?.destroy();
  return true;
}
