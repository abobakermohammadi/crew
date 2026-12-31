#!/usr/bin/env node
// Copies the gateway modules the helper shares into windows/lib, so this folder stands alone on the PC.
// Run after changing those gateway files: node windows/bundle.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SHARED = ['chat.mjs', 'context.mjs', 'errors.mjs', 'files.mjs', 'images.mjs', 'credits.mjs', 'work.mjs', 'names.mjs', 'opencode.mjs', 'screen-wire.mjs', 'slow.mjs', 'struggles.mjs', 'telegram.mjs', 'telegram-vault.mjs', 'teams.mjs', 'text.mjs', 'transcripts.mjs', 'usage.mjs', 'win-shell.mjs', 'workers.mjs'];
export const QR_FILES = ['index.js', 'QR8bitByte.js', 'QRBitBuffer.js', 'QRErrorCorrectLevel.js', 'QRMaskPattern.js', 'QRMath.js', 'QRMode.js', 'QRPolynomial.js', 'QRRSBlock.js', 'QRUtil.js'].map((f) => `vendor/qrcode-terminal/vendor/QRCode/${f}`);
// The part of gateway/projects a machine needs (the jobs and the screen's routes stay on the Mac).
export const PROJECTS = ['accounts.mjs', 'cli.mjs', 'clone.mjs', 'discover.mjs', 'git.mjs', 'harnesses.mjs', 'launch.mjs', 'machine.mjs', 'modes.mjs', 'running.mjs', 'runs.mjs', 'scan.mjs', 'store.mjs', 'worktrees.mjs'];
// teams.mjs asks for './processes.mjs'; on Windows that is our own CIM-based one.
export const SHIM = "export { createProcesses } from '../processes.mjs';\n";

// The browser an agent steers lives on the Mac; here a chat simply starts.
export const NO_BROWSER = "import { spawn } from 'node:child_process';\nexport const browserSpawn = (_session, command, args, options) => spawn(command, args, options.cwd ? { ...options, env: { ...(options.env ?? process.env), PWD: options.cwd } } : options);\n";

export function bundle(here = path.dirname(fileURLToPath(import.meta.url))) {
  const from = path.join(here, '..', 'gateway');
  if (![...SHARED, ...PROJECTS.map((f) => `projects/${f}`)].every((f) => fs.existsSync(path.join(from, f)))) return false;
  const to = path.join(here, 'lib');
  fs.mkdirSync(path.join(to, 'projects'), { recursive: true });
  for (const f of PROJECTS) fs.copyFileSync(path.join(from, 'projects', f), path.join(to, 'projects', f));
  for (const f of SHARED) fs.copyFileSync(path.join(from, f), path.join(to, f));
  for (const f of QR_FILES) {
    fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
    fs.copyFileSync(path.join(from, f), path.join(to, f));
  }
  fs.writeFileSync(path.join(to, 'processes.mjs'), SHIM);
  fs.mkdirSync(path.join(to, 'browser'), { recursive: true });
  fs.writeFileSync(path.join(to, 'browser', 'bridge.mjs'), NO_BROWSER);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(bundle() ? 'windows/lib updated' : 'no ../gateway folder, kept windows/lib as it is');
}
