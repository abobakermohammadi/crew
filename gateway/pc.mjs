// What only a PC on its own can do from its app: a terminal in a project's folder, cleaning a few named
// caches, and letting phones on the same network in. Each only on the owner's click.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { computerName, lanAddresses } from './config.mjs';
import { Failure } from './errors.mjs';
import { pairingLink } from './pair.mjs';

const DAY = 24 * 3600_000;

/** Only these folders' contents, ever. `older`: only what has not changed for that many days. */
export function caches(env) {
  const local = env.LOCALAPPDATA;
  if (!local) return [];
  return [
    { id: 'npm', name: 'npm downloads', folder: path.join(local, 'npm-cache') },
    { id: 'pip', name: 'Python (pip) downloads', folder: path.join(local, 'pip', 'Cache') },
    { id: 'yarn', name: 'Yarn downloads', folder: path.join(local, 'Yarn', 'Cache') },
    { id: 'nuget', name: 'NuGet web cache', folder: path.join(local, 'NuGet', 'v3-cache') },
    { id: 'temp', name: 'Temporary files older than a week', folder: path.join(local, 'Temp'), older: 7 },
  ];
}

const real = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
/** Bytes that would go, and with `remove` take them. Links and junctions are never followed or counted. */
function sweep(folder, before, remove, depth = 0) {
  let bytes = 0;
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const file = path.join(folder, e.name);
    const s = real(file);
    if (!s || s.isSymbolicLink()) continue;
    if (s.isDirectory()) {
      if (depth < 40) bytes += sweep(file, before, remove, depth + 1);
      if (remove) {
        try {
          fs.rmdirSync(file); // only when it is empty now
        } catch {}
      }
    } else if (s.isFile() && s.mtimeMs <= before) {
      try {
        if (remove) fs.unlinkSync(file);
        bytes += s.size;
      } catch {} // in use: it stays
    }
  }
  return bytes;
}

const NEEDS_YES = 'Say yes to bypass permissions first.';

export function createPc({ env, home, config, folderOf, accounts, launcher, start = spawn, now = Date.now, restart = () => setTimeout(() => process.exit(0), 700) }) {
  const list = () => caches(env).filter((c) => real(c.folder)?.isDirectory());
  const before = (c) => (c.older ? now() - c.older * DAY : Infinity);
  const flag = path.join(config.dir, 'network.on');

  function network() {
    const on = fs.existsSync(flag);
    if (!on) return { on };
    const addresses = lanAddresses();
    if (!addresses.lan.length && !addresses.tailscale.length) return { on, problem: 'This PC has no Wi-Fi address right now.' };
    const link = pairingLink({ ...config, name: computerName(), addresses });
    const require = createRequire(import.meta.url);
    const QRCode = require('./vendor/qrcode-terminal/vendor/QRCode');
    const code = new QRCode(-1, require('./vendor/qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel').L);
    code.addData(link);
    code.make();
    return { on, link, squares: code.modules.map((row) => row.map((v) => (v ? '1' : '0')).join('')) };
  }

  let made;
  const own = () => (made ??= launcher ?? import('./projects/launch.mjs').then((m) => m.createLauncher({ env, home })));

  /** A new chat in an ordinary folder. Claude and Codex keep their own transcripts, so it shows like any other. */
  async function chat({ folder, harness, model, effort, mode, confirmFull, task } = {}) {
    if (!['claude', 'codex'].includes(harness)) throw new Failure(400, 'Claude or Codex can start in a plain folder.');
    if (typeof task !== 'string' || !task.trim() || task.length > 4000) throw new Failure(400, 'Say what to do, in at most 4000 characters.');
    if (mode === 'full' && confirmFull !== true) throw new Failure(409, NEEDS_YES);
    let dir = String(folder || '').trim();
    if (!dir) {
      dir = path.join(home, 'Documents', 'Crew');
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!path.isAbsolute(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Failure(404, 'That folder is not on this PC.');
    const words = { dir, harness, prompt: task.trim(), model, effort, mode };
    const start = async (account) => (await own()).plain({ ...words, account });
    // Without a normal sign-in on this PC, the first signed-in account in Crew's list runs it.
    const list = (await accounts?.list().catch(() => null))?.accounts || [];
    const normal = harness !== 'codex' || fs.existsSync(path.join(home, '.codex', 'auth.json'));
    const pick = !normal && list.find((a) => a.tool === harness && a.signedIn !== false && a.state !== 'out');
    const result = pick ? await accounts.withAccount(pick.id, start) : await start(undefined);
    return { ok: true, ...(result?.sessionId ? { sessionId: result.sessionId } : {}) };
  }

  return {
    chat,
    network,
    /** The address only opens after the server starts again, which the app does by itself. */
    setNetwork(on) {
      if (typeof on !== 'boolean') throw new Failure(400, 'On or off?');
      if (on) fs.writeFileSync(flag, '', { mode: 0o600 });
      else fs.rmSync(flag, { force: true });
      restart();
      return { on, restarting: true };
    },
    preview: () => ({ items: list().map((c) => ({ id: c.id, name: c.name, bytes: sweep(c.folder, before(c), false) })) }),
    clean({ ids, confirm } = {}) {
      if (confirm !== true || !Array.isArray(ids)) throw new Failure(409, 'Choose what to clean and confirm it.');
      const chosen = list().filter((c) => ids.includes(c.id));
      if (chosen.length !== ids.length) throw new Failure(400, 'Only the listed folders can be cleaned.');
      return { freed: chosen.reduce((n, c) => n + sweep(c.folder, before(c), true), 0) };
    },
    /** Windows Terminal, or PowerShell, opened in the folder. The folder is where it starts, never part of a command. */
    async terminal(project) {
      const folder = await folderOf(String(project)).catch(() => null);
      if (!folder) throw new Failure(404, 'That project is not on this PC.');
      // Never let the project working directory supply the terminal executable.
      const wt = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe');
      const terminal = wt && fs.existsSync(wt) ? wt : path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const child = start(terminal, terminal === wt ? ['-d', '.'] : [], { cwd: folder, env, detached: true, stdio: 'ignore' });
      await new Promise((resolve, reject) => {
        child.once('error', () => reject(new Failure(500, 'Could not open the terminal. Try again.')));
        child.once('spawn', resolve);
      });
      child.unref?.();
      return { ok: true };
    },
  };
}
