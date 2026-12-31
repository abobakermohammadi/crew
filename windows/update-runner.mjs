#!/usr/bin/env node
// Windows updater runner: verifies the staged zip, backs up the previous code (never data/,
// chats, accounts or settings), stops Crew via windows/instance.mjs, runs the existing install
// step, starts Crew again, and rolls back automatically if the new version does not start within 60 s.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { FILES, copyFiles, copyRuntime, copyServer } from './install.mjs';
import { pipeName, stopRunning } from './instance.mjs';

export const START_TIMEOUT_MS = 60_000;

async function verifyFileSum(filePath, expected) {
  const actual = await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (d) => { size += d.length; hash.update(d); });
    stream.on('error', reject);
    stream.on('end', () => resolve({ size, sha256: hash.digest('hex') }));
  });
  if (actual.size !== expected.size) {
    throw new Error(`Update stopped: the file size does not match (${actual.size} instead of ${expected.size}). Nothing was installed.`);
  }
  if (actual.sha256 !== String(expected.sha256).toLowerCase()) {
    throw new Error('Update stopped: the file checksum does not match. Nothing was installed.');
  }
  return actual;
}

// Code-only directories: chats, accounts and settings in data/, app.dat, config.json, view.json are NEVER touched.
const CODE_DIRS = ['server', 'runtime'];
const PROTECTED_TOP = new Set(['data', 'app.dat', 'app.dat.tmp', 'config.json', 'config.json.tmp', 'view.json', 'CrewBrowser', 'stats', 'projects', 'updates']);

function isProtectedRel(rel) {
  const first = rel.split(/[\\/]/)[0];
  return PROTECTED_TOP.has(first);
}

/** Copies only Crew's installed code files (never user data) between two directories. */
export function copyCodeSnapshot(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  for (const rel of FILES) {
    if (isProtectedRel(rel)) continue;
    const src = path.join(from, rel);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(to, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
  for (const d of CODE_DIRS) {
    const src = path.join(from, d);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(to, d), { recursive: true });
  }
}

/** Restores the previously backed-up code into installDir without touching user data. */
export function restoreCodeSnapshot(backupDir, installDir) {
  if (!fs.existsSync(backupDir)) throw new Error('No previous version backup was found.');
  // Remove replaced server/runtime code so stale files from a broken update don't linger.
  for (const d of CODE_DIRS) {
    const src = path.join(backupDir, d);
    const dest = path.join(installDir, d);
    if (fs.existsSync(src)) {
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true });
    }
  }
  for (const rel of FILES) {
    if (isProtectedRel(rel)) continue;
    const src = path.join(backupDir, rel);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(installDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

/** Extracts a zip into outDir while checking zip entries to block path traversal. */
export function extractZipSafe(zipPath, outDir, { run = execFileSync } = {}) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  if (process.platform === 'win32') {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = `
      $ErrorActionPreference='Stop'
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $zip=[System.IO.Compression.ZipFile]::OpenRead($env:CREW_ZIP)
      try {
        foreach ($e in $zip.Entries) {
          $n=$e.FullName -replace '\\\\','/'
          if ($n -match '^/' -or $n -match '^[A-Za-z]:' -or $n.Split('/') -contains '..') { throw "Unsafe path in zip" }
        }
      } finally { $zip.Dispose() }
      Expand-Archive -LiteralPath $env:CREW_ZIP -DestinationPath $env:CREW_OUT -Force
    `;
    run(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, CREW_ZIP: zipPath, CREW_OUT: outDir },
    });
    return;
  }
  // POSIX fallback (used by tests or development on macOS/Linux).
  const list = run('/usr/bin/unzip', ['-Z1', zipPath], { stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').split(/\r?\n/).filter(Boolean);
  for (const name of list) {
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) {
      throw new Error('Unsafe path in update zip.');
    }
  }
  run('/usr/bin/unzip', ['-q', '-o', zipPath, '-d', outDir], { stdio: 'ignore' });
}

async function defaultStart(installDir) {
  const bundled = path.join(installDir, 'runtime', 'node.exe');
  const node = fs.existsSync(bundled) ? bundled : process.execPath;
  const child = spawn(node, ['--max-old-space-size=64', path.join(installDir, 'helper.mjs'), '--open'], {
    cwd: installDir,
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  await once(child, 'spawn');
  child.unref();
  return child;
}

function defaultInstallStep(fromDir, installDir) {
  copyFiles(fromDir, installDir);
  copyServer(fromDir, installDir);
  copyRuntime(fromDir, installDir);
}

async function waitForStart(healthCheck, timeoutMs, pollMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await healthCheck()) return true;
    } catch {}
    const left = deadline - Date.now();
    if (left > 0) await delay(Math.min(pollMs, left));
  }
  return false;
}

function defaultHealthCheck(installDir, startedAt) {
  const marker = path.join(installDir, 'connected.pid');
  try {
    const stat = fs.statSync(marker);
    return stat.mtimeMs >= startedAt && Number(fs.readFileSync(marker, 'utf8').trim()) > 0;
  } catch {
    return false;
  }
}

/**
 * Performs the full Windows update with backup and automatic 60-second rollback.
 * All steps are injectable so tests can run with a local fake server and fake process.
 */
export async function applyWindowsUpdate({
  zipPath,
  expected,
  stagingDir,
  installDir,
  backupDir = path.join(installDir, 'updates', 'previous'),
  timeoutMs = START_TIMEOUT_MS,
  pollMs = 250,
  stopMs = 8000,
  stop = (dir) => stopRunning(pipeName(dir), stopMs),
  extract = extractZipSafe,
  installStep = defaultInstallStep,
  start = defaultStart,
  healthCheck,
  backup = copyCodeSnapshot,
  restore = restoreCodeSnapshot,
}) {
  if (expected) await verifyFileSum(zipPath, expected);
  const unpacked = path.join(stagingDir, 'unpacked');
  extract(zipPath, unpacked);
  if (!fs.existsSync(path.join(unpacked, 'helper.mjs'))) {
    throw new Error('The update package is missing helper.mjs. Nothing was installed.');
  }

  backup(installDir, backupDir);

  const stopped = await stop(installDir);
  if (!stopped) {
    throw new Error('Crew is still running. Close Crew or restart the PC, then try updating again.');
  }

  const checkStarted = (since) => (healthCheck ? healthCheck(since) : defaultHealthCheck(installDir, since));
  const rollback = async (reason) => {
    if (!await stop(installDir)) throw new Error('Crew is still running. Close Crew before restoring the previous version.');
    restore(backupDir, installDir);
    const retryAt = Date.now();
    await start(installDir);
    const recovered = await waitForStart(() => checkStarted(retryAt), Math.min(timeoutMs, 30_000), pollMs);
    return {
      ok: false,
      rolledBack: true,
      recovered,
      message: recovered
        ? `${reason} The version before it is back. Your chats, accounts and settings were not touched.`
        : `${reason} The previous version was restored, please open Crew again. Your chats, accounts and settings were not touched.`,
    };
  };

  try {
    await installStep(unpacked, installDir);
  } catch {
    return rollback('The new version could not be installed.');
  }

  const startedAt = Date.now();
  try {
    await start(installDir);
  } catch {
    return rollback('The new version did not start.');
  }

  const ok = await waitForStart(() => checkStarted(startedAt), timeoutMs, pollMs);
  if (!ok) {
    return rollback('The new version did not start within 60 seconds.');
  }
  return {
    ok: true,
    rolledBack: false,
    message: 'Crew is updated and running. Your chats, accounts and settings were not touched.',
  };
}

/** Spawns this script detached from a staging copy so stopping Crew never kills the updater. */
export async function runDetachedUpdate({ zipPath, stagingDir, manifest, sha256, installDir }) {
  const jobFile = path.join(stagingDir, 'job.json');
  const zipEntry = manifest.files.find((f) => f.name === path.basename(zipPath));
  fs.writeFileSync(jobFile, JSON.stringify({
    zipPath,
    stagingDir,
    installDir,
    expected: zipEntry || { name: path.basename(zipPath), size: fs.statSync(zipPath).size, sha256 },
  }), { mode: 0o600 });
  const here = path.dirname(path.resolve(import.meta.filename));
  // Windows locks the running executable. Keep it outside runtime during replacement and rollback.
  const runner = path.join(stagingDir, 'node.exe');
  fs.copyFileSync(process.execPath, runner);
  launchRunner(runner, path.join(here, 'update-runner.mjs'), jobFile, stagingDir);
  return {
    ok: true,
    started: true,
    rolledBack: false,
    message: 'Downloading checked. Crew will restart to finish updating; if the new version does not start within 60 seconds, the previous one comes back.',
  };
}

// taskkill /T walks parent PIDs even for detached processes. The short-lived
// launcher exits before the updater asks the helper to stop the gateway.
export function launchRunner(node, script, job, cwd) {
  execFileSync(node, ['-e', `
    const child = require('node:child_process').spawn(process.execPath, process.argv.slice(1), {
      detached: true, windowsHide: true, stdio: 'ignore'
    });
    child.once('spawn', () => child.unref());
  `, script, '--job', job], { cwd, windowsHide: true, stdio: 'ignore' });
}

async function main(args) {
  const idx = args.indexOf('--job');
  if (idx === -1 || !args[idx + 1]) throw new Error('Usage: node update-runner.mjs --job <job.json>');
  const job = JSON.parse(fs.readFileSync(args[idx + 1], 'utf8'));
  const result = await applyWindowsUpdate(job);
  const logFile = path.join(job.installDir, 'updates', 'last-update.json');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, JSON.stringify({ at: Date.now(), ...result }), { mode: 0o600 });
  if (!result.ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
