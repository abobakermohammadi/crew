// Stage only manifest entries, including the sibling web/ source. No profile or pairing files.
// `node windows/pack.mjs <folder with node.exe and LICENSE>` puts Node inside, so the PC needs nothing first.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FILES, copyFiles, copyServer } from './install.mjs';

// node.exe of v24.24.0 win-x64, checked against nodejs.org's SHASUMS256.
export const NODE_SHA256 = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e';

const PUBLIC_REPO = 'abobakermohammadi/crew';

export function checkRuntime(folder, sum = NODE_SHA256) {
  const file = path.join(folder, 'node.exe');
  if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== sum) throw new Error('That node.exe is not the one checked: nothing was packed.');
  if (!fs.existsSync(path.join(folder, 'LICENSE'))) throw new Error('Node\'s LICENSE is missing beside node.exe.');
}

/** Words that only the person packing has: their user name, home folder, computer and git identity. */
export function ownWords(env = process.env) {
  const ask = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).toString().trim();
    } catch {
      return '';
    }
  };
  const words = [os.userInfo().username, os.homedir(), os.hostname().replace(/\.(local|home)$/, ''), ask('git', ['config', '--global', 'user.name']), ask('git', ['config', '--global', 'user.email']),
    ...(process.platform === 'darwin' ? [ask('scutil', ['--get', 'ComputerName'])] : [])];
  return [...new Set(words.filter((w) => w && w.length > 3 && !/^crew(@localhost)?$/i.test(w)))];
}

/** Refuses a package that holds a pairing line, a key or certificate, a home address, or anything naming its maker. */
export function refusals(folder, words = ownWords()) {
  const bad = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(folder, rel), { withFileTypes: true })) {
      const next = path.join(rel, e.name);
      if (rel === '' && e.name === 'runtime') continue; // Node itself, checked by its sum
      if (e.isDirectory()) walk(next);
      else {
        if (/^(token|agent-token|machine-token|config\.json|view\.json|app\.dat|logins\.json|auth\.json)$|\.(pem|key|p12|env)$/i.test(e.name)) bad.push(`${next}: a private file`);
        const text = fs.readFileSync(path.join(folder, next), 'latin1');
        if (/crew(-windows|-machine)?:\/\/pair\?d=[A-Za-z0-9_-]{24,}/.test(text)) bad.push(`${next}: a pairing line`);
        if (/-----BEGIN [A-Z ]*(CERTIFICATE|PRIVATE KEY)-----\r?\n[A-Za-z0-9+/]{40}/.test(text)) bad.push(`${next}: a certificate or key`);
        if (/\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.[1-9]\d{0,2}\b|\b[\w-]+\.ts\.net\b/.test(text) && !next.endsWith('config.mjs')) bad.push(`${next}: a private network address`);
        // The public address of Crew itself is meant to be there; the name anywhere else is not.
        const rest = text.toLowerCase().replaceAll(PUBLIC_REPO, '');
        for (const w of words) if (rest.includes(w.toLowerCase())) bad.push(`${next}: a name or path of yours`);
      }
    }
  };
  walk('');
  return [...new Set(bad)];
}

function pack(runtime) {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  if (runtime) checkRuntime(runtime);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-pack-'));
  try {
    copyFiles(dir, stage);
    copyServer(dir, stage);
    const extra = ['server'];
    // The Swift the Android steps read; it refuses anything private, and then the kit goes without it.
    try {
      execFileSync(process.execPath, [path.join(dir, '..', 'gateway', 'android-reference.mjs'), path.join(stage, 'server', 'android-kit')], { stdio: 'inherit' });
    } catch {
      console.error('The Android reference files were not made.');
    }
    if (runtime) {
      fs.mkdirSync(path.join(stage, 'runtime'));
      for (const f of ['node.exe', 'LICENSE']) fs.copyFileSync(path.join(runtime, f), path.join(stage, 'runtime', f));
      extra.push('runtime');
    }
    const bad = refusals(stage);
    if (bad.length) throw new Error('Nothing was packed. Take these out first:\n' + bad.join('\n'));
    const archive = execFileSync('/usr/bin/zip', ['-qXr', '-', ...FILES, ...extra], { cwd: stage, maxBuffer: 1 << 30 });
    // With Node inside it is too big for the repository, so it has its own name, which git ignores.
    const dest = new URL(runtime ? 'Crew-Windows-full.zip' : 'Crew-Windows.zip', import.meta.url);
    fs.writeFileSync(dest, archive);
    console.log(fileURLToPath(dest));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) pack(process.argv[2]);
