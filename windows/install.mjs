#!/usr/bin/env node
// Installs for the current user only: files in %LOCALAPPDATA%\Crew and one hidden Startup entry. No admin.
//   node install.mjs              (asks for the pairing link unless already paired)
//   node install.mjs --pair       (pair again)
//   node install.mjs --uninstall
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { identity, shortCode, usable } from './screen-seal.mjs';
import { pipeName, stopRunning } from './instance.mjs';
import { PROJECTS, SHARED } from './bundle.mjs';
import { crewDir, loadConfig, parsePairing, saveConfig } from './config.mjs';
import { dpapi, ownerPair, ownerConfig, windowsPair } from './protect.mjs';
import { assets, webRoot } from './app.mjs';
import { aloneMark } from './alone.mjs';
import { createClient } from './net.mjs';

export const FILES = ['test/first-start.mjs', 'app.mjs', 'protect.mjs', 'icon.mjs', 'Crew.ico', ...assets.map(f => 'web/' + f), 'alone.mjs', 'tray.mjs', 'tray.ps1', 'bundle.mjs', 'collect.mjs', 'config.mjs', 'health.mjs', 'helper.mjs', 'install.mjs', 'leads.mjs', 'log.mjs', 'net.mjs', 'processes.mjs', 'send.mjs',
  'instance.mjs', 'update-runner.mjs', 'pack.mjs', 'screen-input.mjs', 'screen-seal.mjs', 'screen.mjs', 'CrewScreen.cs', 'Install Crew.cmd', 'Uninstall Crew.cmd', 'Forget Crew Viewers.cmd', 'README.md', 'setup.ps1', 'uninstall.ps1',
  ...[...SHARED, 'processes.mjs', 'browser/bridge.mjs'].map((f) => `lib/${f}`), ...PROJECTS.map((f) => `lib/projects/${f}`)];
const MB = 1024 ** 2;
const SPARE = 300 * MB;
const RUNTIME = ['alone.json', 'runtime/node.exe', 'runtime/LICENSE', 'app.dat', 'app.dat.tmp', 'config.json.tmp', 'view.json', 'Open.vbs', 'CrewScreen.exe', 'connected.pid', 'config.json', 'crew.log', 'helper.log', 'helper.log.old', 'helper.pid', 'helper.sock', 'projects/machine.json', 'projects/resume.json', 'projects/worktrees.json'];

export const startupFile = (env = process.env, P = path) =>
  P.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'CrewHelper.vbs');

/** Runs node hidden (window style 0). Windows paths cannot contain quotes, so doubling them is all VBScript needs. */
export function vbs(node, dir, P = path.win32, open = false) {
  const q = (s) => String(s).replaceAll('"', '""');
  return [
    'Set sh = CreateObject("WScript.Shell")',
    `sh.CurrentDirectory = "${q(dir)}"`,
    `sh.Run """${q(node)}"" --max-old-space-size=64 ""${q(P.join(dir, 'helper.mjs'))}""${open ? ' --open' : ''}", 0, False`,
    '',
  ].join('\r\n');
}

export function copyFiles(from, to) {
  for (const f of FILES) {
    const dest = path.join(to, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const source = f.startsWith('web/') && !fs.existsSync(path.join(from, f)) ? path.join(webRoot, path.basename(f)) : path.join(from, f);
    fs.copyFileSync(source, dest);
  }
}

// The server's own code, for a PC on its own. In the package it lies under server/, in a checkout beside windows/.
const SERVER = ['gateway', 'plugins', 'rooms', 'chief', 'locker', 'relay'];
const WANTED = /\.(mjs|json|md)$|^crew-browser$/;
export function serverFiles(root) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const next = `${rel}/${e.name}`;
      if (e.isDirectory() && !['test', 'node_modules'].includes(e.name)) walk(next);
      else if (e.isFile() && (WANTED.test(e.name) || /^(gateway\/vendor\/)/.test(next)) && !e.name.endsWith('.test.mjs')) out.push(next);
    }
  };
  if (fs.existsSync(path.join(root, 'gateway/share.mjs'))) out.push('tools/public.mjs');
  for (const d of SERVER) if (fs.existsSync(path.join(root, d))) walk(d);
  return out;
}
export const serverRoot = (from) => (fs.existsSync(path.join(from, 'server', 'gateway')) ? path.join(from, 'server') : path.join(from, '..'));
export function copyServer(from, to) {
  const root = serverRoot(from);
  const files = [...serverFiles(root).map((f) => [path.join(root, f), f]),
    // The server measures this PC with the helper's own two files.
    ...['health.mjs', 'processes.mjs'].map((f) => [path.join(from, f), `windows/${f}`])];
  for (const [source, rel] of files) {
    const dest = path.join(to, 'server', rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest);
  }
  // Keep the same gateway import on desktop and Windows. The runner belongs
  // beside the helper, with its installer and instance dependencies.
  fs.writeFileSync(path.join(to, 'server/windows/update-runner.mjs'),
    "export { runDetachedUpdate } from '../../update-runner.mjs';\n");
  // The gateway serves the Telegram mini app from its own web folder.
  const web = path.join(root, 'web');
  if (fs.existsSync(path.join(web, 'mini.html'))) {
    fs.mkdirSync(path.join(to, 'server', 'web'), { recursive: true });
    for (const f of fs.readdirSync(web)) if (/\.(mjs|css|html|png|jpg|json)$/.test(f)) fs.copyFileSync(path.join(web, f), path.join(to, 'server', 'web', f));
  }
  // "Make the Android app" copies this whole folder.
  const kit = path.join(root, 'android-kit');
  if (fs.existsSync(kit)) fs.cpSync(kit, path.join(to, 'server', 'android-kit'), { recursive: true });
}
/** The Node that came in the package: the PC needs none of its own. */
export function copyRuntime(from, to) {
  if (!fs.existsSync(path.join(from, 'runtime', 'node.exe'))) return null;
  fs.mkdirSync(path.join(to, 'runtime'), { recursive: true });
  for (const f of ['node.exe', 'LICENSE']) if (fs.existsSync(path.join(from, 'runtime', f))) fs.copyFileSync(path.join(from, 'runtime', f), path.join(to, 'runtime', f));
  return path.join(to, 'runtime', 'node.exe');
}
/** Said before anything is copied: a half-installed app is worse than none. */
export function roomFor(from, to, alone, free = (p) => {
  const s = fs.statfsSync(p);
  return s.bavail * s.bsize;
}) {
  const size = (f) => fs.statSync(f, { throwIfNoEntry: false })?.size || 0;
  const root = serverRoot(from);
  const need = size(path.join(from, 'runtime', 'node.exe')) + (alone ? serverFiles(root).reduce((n, f) => n + size(path.join(root, f)), 0) : 0) + (alone ? SPARE : SPARE / 3);
  const have = free(fs.existsSync(to) ? to : path.dirname(to));
  if (have < need) throw Error(`Crew needs about ${Math.ceil(need / MB)} MB free on this PC and there is ${Math.floor(have / MB)} MB. Free some space, then run Install Crew again.`);
}

/** Removes only what we put there, then the folders if they ended up empty. */
/** Files 0.1.2 brought and nothing uses any more: only taken away. */
const RETIRED = ['telegram.mjs', 'telegram-vault.mjs', ...['index.js', 'QR8bitByte.js', 'QRBitBuffer.js', 'QRErrorCorrectLevel.js', 'QRMaskPattern.js', 'QRMath.js', 'QRMode.js', 'QRPolynomial.js', 'QRRSBlock.js', 'QRUtil.js'].map((f) => `vendor/qrcode-terminal/vendor/QRCode/${f}`)].map((f) => `lib/${f}`);
export function removeFiles(dir, startup) {
  fs.rmSync(startup, { force: true });
  // Code only: the accounts and chats in data/ stay.
  fs.rmSync(path.join(dir, 'server'), { recursive: true, force: true });
  for (const f of [...FILES, ...RETIRED, ...RUNTIME]) {
    try {
      fs.rmSync(path.join(dir, f), { force: true });
    } catch {} // the Node that is running this cannot take itself away
  }
  // The usage counts: one small file per day, made by the helper.
  const stats = path.join(dir, 'stats');
  for (const f of fs.existsSync(stats) ? fs.readdirSync(stats) : []) if (/^(day-.*|files)\.json(\.tmp)?$/.test(f)) fs.rmSync(path.join(stats, f), { force: true });
  for (const d of [
    path.join(dir, 'test'),
    path.join(dir, 'web'),
    path.join(dir, 'lib', 'projects'),
    path.join(dir, 'lib', 'browser'),
    path.join(dir, 'lib', 'vendor', 'qrcode-terminal', 'vendor', 'QRCode'),
    path.join(dir, 'lib', 'vendor', 'qrcode-terminal', 'vendor'),
    path.join(dir, 'lib', 'vendor', 'qrcode-terminal'),
    path.join(dir, 'lib', 'vendor'),
    path.join(dir, 'lib'),
    path.join(dir, 'projects'),
    path.join(dir, 'runtime'),
    stats,
    dir,
  ]) {
    try {
      fs.rmdirSync(d);
    } catch {}
  }
}

export function compiler(env) {
  return path.win32.join(env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe');
}

export function compileScreen(dir, run = execFileSync) {
  try {
    run(compiler(process.env), ['/nologo', '/target:winexe', '/optimize+', '/unsafe', '/reference:System.Drawing.dll',
      '/reference:System.Windows.Forms.dll', '/out:CrewScreen.exe', 'CrewScreen.cs'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  } catch {
    throw Error('Windows could not build the screen helper with .NET Framework.');
  }
}

const plainName = (v) => String(v?.name ?? '').replace(/[^A-Za-z0-9 ._'-]/g, '').slice(0, 40) || 'A Crew app';

/**
 * Setup's questions: start at sign-in, then one answer per device. Nobody gets to see this PC
 * without it, also on the first install. `list` asks the paired Mac which apps it knows; `key`
 * is this PC's identity from before.
 */
export async function choices(config, ask, { list = async () => [], say = console.log, key } = {}) {
  if (!config) {
    const link = await ask('Paste the connection line from your Mac and press Enter. It stays hidden.\n', true);
    config = parsePairing(link, { computer: process.env.COMPUTERNAME });
  }
  const { invited = [], ...saved } = config;
  const startup = !/^n(o)?$/i.test((await ask('Start Crew with Windows? [Y/n] ')).trim());
  let known = saved.screen?.viewers ?? [];
  let listed;
  try {
    listed = (await list(saved)).filter((v) => usable(v?.pub)).slice(0, 8);
  } catch {
    say('Could not ask your Mac about devices. Run Install Crew again when it is awake to add or check them.');
  }
  // An app the owner removed on the Mac loses its place here too.
  if (listed) known = known.filter((v) => listed.some((l) => l.pub === v.pub));
  const answer = async (prompt) => (await ask(prompt)).trim().toLowerCase();
  const viewers = [];
  const asked = new Set();
  for (const v of known) {
    asked.add(v.pub);
    const a = await answer(`\nTrusted now: ${plainName(v)}, code ${shortCode(v.pub)}, may watch${v.control ? ' and control' : ''}.\n`
      + 'Press Enter to keep it, or type w (watch only), c (watch and control) or n (remove): ');
    if (a !== 'n') viewers.push({ ...v, control: a === 'c' || (a !== 'w' && v.control) });
  }
  for (const v of [...(listed ?? []), ...invited.filter((v) => usable(v.pub))]) {
    if (asked.has(v.pub) || viewers.length >= 8) continue;
    asked.add(v.pub);
    const a = await answer(`\nMay ${plainName(v)} see this PC’s screen? Its code: ${shortCode(v.pub)}\n`
      + 'Only if that device itself shows the same code: type w to let it watch, c to let it watch and control. Enter means no: ');
    if (a === 'w' || a === 'c') viewers.push({ pub: v.pub, name: plainName(v), control: a === 'c' });
  }
  if (!asked.size) say('No app of yours has asked to see this PC yet. Open Health in Crew on your Mac or iPhone, then run Install Crew again. Chats, health and closing apps already work.');
  const screen = { key: key ?? saved.screen?.key ?? identity().key, viewers };
  return { config: { ...saved, screen }, startup };
}

function launch(dir, open = false, node = process.execPath) {
  return spawn(node, ['--max-old-space-size=64', path.join(dir, 'helper.mjs'), ...(open ? ['--open'] : [])],
    { cwd: dir, detached: true, windowsHide: true, stdio: 'ignore' });
}

/**
 * The connection line, asked until it reads (three tries). The one line of today holds both; the two older
 * kinds still work: crew:// for the app, then crew-machine:// for health and screen, or Enter to leave it.
 */
export async function pairing(ask, { computer, say = console.log } = {}) {
  let owner, machine;
  for (let tries = 0; !owner; ++tries) {
    const line = (await ask(machine ? 'Now paste the other line, the one that starts with crew://\n' : 'On your Mac: Crew, Connect your Windows PC, Copy. Paste the line here and press Enter. It stays hidden.\n', true)).trim();
    try {
      if (line.startsWith('crew-windows:')) return windowsPair(line, { computer });
      if (line.startsWith('crew-machine:')) machine = parsePairing(line, { computer });
      else owner = ownerPair(line);
    } catch {
      if (tries >= 2) throw Error('The line could not be read. Copy it again on the Mac and run Install Crew again.');
      say('That is not the whole line. Copy it again and paste it.');
    }
  }
  if (!machine) {
    const line = (await ask('If you also have a crew-machine:// line, paste it now. Otherwise press Enter.\n', true)).trim();
    if (line) machine = parsePairing(line, { computer });
  }
  return { owner, machine };
}

/** The one question of a first install. Enter means: use Crew on this PC by itself. */
export async function wantsMac(ask, say = console.log) {
  say('\n1  Use Crew on this PC   (press Enter)\n2  Connect to a Mac that runs Crew');
  return /^\s*2/.test(await ask('Your choice: '));
}

/** Works without the Mac: nobody may see this PC any more, whatever the Mac says. */
export async function forget(dir, { stop = stopRunning, start = (d) => launch(d).unref(), say = console.log } = {}) {
  const config = loadConfig(dir);
  const stopped = await stop(pipeName(dir));
  if (config.screen) saveConfig(dir, { ...config, screen: { ...config.screen, viewers: [] } });
  if (!stopped) return say('No device is allowed any more. Crew did not stop, so restart this PC to be sure.');
  start(dir);
  say('No device may see this PC now. Run Install Crew to allow one again.');
}

function shortcut(dir, link, node) {
  const file = path.join(dir, 'Open.vbs');
  fs.writeFileSync(file, '\ufeff' + vbs(node, dir, path.win32, true), 'utf16le');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  const program = `$ErrorActionPreference='Stop'
    $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CREW_LINK)
    $s.TargetPath=Join-Path $env:SystemRoot 'System32\\wscript.exe'
    $s.Arguments='"' + $env:CREW_OPEN + '"'
    $s.IconLocation=(Join-Path $env:CREW_ROOT 'Crew.ico') + ',0'
    $s.WorkingDirectory=$env:CREW_ROOT
    $s.Save()`;
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',program], { windowsHide:true, stdio:'ignore',
      env:{...process.env, CREW_LINK:link, CREW_ROOT:dir, CREW_OPEN:file} });
}

async function installAlone({ from, dir, startup, link, startsWithWindows }) {
  roomFor(from, dir, true);
  if (!await stopRunning(pipeName(dir))) throw Error('Crew is still running. Restart the PC, then run Install Crew again.');
  await delay(500);
  console.log('\nInstalling Crew on this PC...');
  if (path.resolve(from).toLowerCase() !== path.resolve(dir).toLowerCase()) copyFiles(from, dir);
  copyServer(from, dir);
  const node = copyRuntime(from, dir) || process.execPath;
  fs.writeFileSync(aloneMark(dir), '{}');
  shortcut(dir, link, node);
  if (startsWithWindows) {
    fs.mkdirSync(path.dirname(startup), { recursive: true });
    fs.writeFileSync(startup, `\ufeff${vbs(node, dir)}`, 'utf16le');
  } else fs.rmSync(startup, { force: true });
  const marker = path.join(dir, 'connected.pid');
  fs.rmSync(marker, { force: true });
  const child = launch(dir, true, node);
  await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
  child.unref();
  console.log('Starting...');
  for (let i = 0; i < 240; ++i) {
    await delay(250);
    if (child.exitCode !== null) throw Error('Crew stopped. Run Install Crew again.');
    if (fs.existsSync(marker)) return console.log('Done. Crew is starting. You find it in Start too.');
  }
  throw Error('Crew is installed but did not start. Restart the PC and open Crew from Start.');
}

async function main(args) {
  if (process.platform !== 'win32') throw new Error('This installs on Windows only.');
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Node 20 or newer is needed (https://nodejs.org).');
  const from = path.dirname(fileURLToPath(import.meta.url));
  const dir = crewDir();
  const startup = startupFile(process.env, path.win32);
  const link = path.join(path.dirname(startup), 'Crew.lnk');
  if (args.includes('--uninstall')) {
    if (!await stopRunning(pipeName(dir))) throw Error('Crew is still running. Restart the PC, then uninstall again.');
    fs.rmSync(link, { force: true });
    fs.rmSync(path.join(dir, 'CrewBrowser'), { recursive: true, force: true, maxRetries: 3 });
    removeFiles(dir, startup);
    console.log('Crew app and helper removed.');
    return;
  }
  if (args.includes('--forget')) return forget(dir);
  const installed = fs.existsSync(aloneMark(dir));
  const paired = fs.existsSync(path.join(dir, 'app.dat')) || fs.existsSync(path.join(dir, 'config.json'));
  if (!args.includes('--pair') && !paired) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const mac = !installed && (await wantsMac((q) => rl.question(q)));
    const startsWithWindows = !mac && !/^n(o)?$/i.test((await rl.question('Start Crew with Windows? [Y/n] ')).trim());
    rl.close();
    if (!mac) return installAlone({ from, dir, startup, link, startsWithWindows });
  }
  let previous, key;
  try {
    const old = loadConfig(dir);
    key = old.screen?.key;
    if (!args.includes('--pair')) previous = old;
  } catch {
    if (!args.includes('--pair') && fs.existsSync(path.join(dir, 'config.json'))) {
      throw Error('The previous PC connection could not be read. Run node install.mjs --pair to reconnect.');
    }
  }
  const list = async (config) => {
    const client = createClient(config);
    try {
      return (await client.request('GET', '/v1/screen/windows/viewers', undefined, 8000)).viewers;
    } finally { client.close(); }
  };
  // Do not echo or keep the connection line in readline history.
  let hidden = false;
  const output = new Writable({ write(chunk, encoding, done) {
    if (!hidden) process.stdout.write(chunk);
    done();
  } });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: !!process.stdin.isTTY, historySize: 0 });
  const ask = async (prompt, secret = false) => {
    process.stdout.write(prompt);
    hidden = secret;
    const answer = await rl.question('');
    hidden = false;
    if (secret) console.log();
    return answer;
  };
  let owner, config, auto;
  try {
    if (!args.includes('--pair') && fs.existsSync(path.join(dir, 'app.dat'))) owner = ownerConfig(dir);
    if (!owner) {
      const got = await pairing(ask, { computer: process.env.COMPUTERNAME });
      owner = got.owner;
      if (!previous && got.machine && !/^n(o)?$/i.test((await ask('Show this PC’s health and its agents on your Mac? [Y/n] ')).trim())) previous = got.machine;
    }
    if (previous && previous.fp !== owner.fp) throw Error('This PC is connected to two different Macs. Run node install.mjs --pair.');
    if (previous) ({ config, startup: auto } = await choices(previous, ask, { list, key }));
    else auto = !/^n(o)?$/i.test((await ask('Start Crew with Windows? [Y/n] ')).trim());
  } finally { rl.close(); }
  roomFor(from, dir, false);
  const protectedOwner = dpapi(JSON.stringify(owner));
  // Nothing is changed until the old helper is certainly gone.
  if (!await stopRunning(pipeName(dir))) throw Error('Crew is still running. Restart the PC, then run Install Crew again.');
  await delay(500); // the screen helper ends with it
  if (path.resolve(from).toLowerCase() !== path.resolve(dir).toLowerCase()) copyFiles(from, dir);
  const node = copyRuntime(from, dir) || process.execPath;
  fs.rmSync(aloneMark(dir), { force: true });
  if (config?.screen.viewers.length) {
    try {
      compileScreen(dir);
      console.log(`\nThis PC's code: ${shortCode(identity(config.screen.key).pub)}\nThe first time, your Mac or iPhone shows a code. Say yes only if it is this one.\n`);
    } catch {
      delete config.screen;
      console.log('Windows could not build Crew Screen with .NET Framework. Screen sharing is off. Continuing with chat and health.');
    }
  }
  if (config) saveConfig(dir, config);
  else if (args.includes('--pair')) fs.rmSync(path.join(dir, 'config.json'), {force:true});
  fs.writeFileSync(path.join(dir,'app.dat.tmp'),protectedOwner);
  fs.renameSync(path.join(dir,'app.dat.tmp'),path.join(dir,'app.dat'));
  shortcut(dir, link, node);
  if (auto) {
    fs.mkdirSync(path.dirname(startup), { recursive: true });
    fs.writeFileSync(startup, `\ufeff${vbs(node, dir)}`, 'utf16le');
  } else fs.rmSync(startup, { force: true });
  const marker = path.join(dir, 'connected.pid');
  fs.rmSync(marker, { force: true });
  const child = launch(dir, true, node);
  await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
  child.unref();
  if (!config) return console.log('Done. Crew is open. You find it in Start too.');
  console.log('Crew is open. Connecting to your Mac as ' + config.name + '...');
  for (let i = 0; i < 80; ++i) {
    await delay(250);
    if (child.exitCode !== null) throw Error('Crew stopped. Run Install Crew again.');
    try {
      if (Number(fs.readFileSync(marker, 'utf8')) === child.pid) return console.log('Done. Connected to your Mac.');
    } catch {}
  }
  console.log('Crew is installed and still trying. Keep the Mac awake, on the same Wi-Fi as this PC, or switch Tailscale on on both.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
