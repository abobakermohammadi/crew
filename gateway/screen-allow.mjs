#!/usr/bin/env node
// Turns screen sharing on or off. Typed by the person, on the Mac:
//   node gateway/screen-allow.mjs status | on | on control | off | off control
// "on" allows viewing. "on control" also allows control. "off control" leaves viewing on.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const OFF = Object.freeze({ view: false, control: false });

export const allowFile = (dir) => path.join(dir, 'screen.json');

/** Anything unexpected (missing, a link, loose permissions, bad JSON) means off. */
export function readAllow(dir) {
  try {
    const file = allowFile(dir);
    const s = fs.lstatSync(file);
    if (!s.isFile() || (s.mode & 0o077) !== 0 || (process.getuid && s.uid !== process.getuid())) return OFF;
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    const view = v.view === true;
    return { view, control: view && v.control === true };
  } catch {
    return OFF;
  }
}

export function writeAllow(dir, { view, control }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = allowFile(dir);
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ view: !!view, control: !!(view && control) }) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

export function plan(args, now) {
  const [verb, what] = args;
  if (what !== undefined && what !== 'view' && what !== 'control') return null;
  if (verb === 'on') return what === 'control' ? { view: true, control: true } : { view: true, control: now.control };
  if (verb === 'off') return what === 'control' ? { view: now.view, control: false } : { view: false, control: false };
  return null;
}

const describe = (a) => `viewing ${a.view ? 'ON' : 'off'}, control ${a.control ? 'ON' : 'off'}`;

async function main(args) {
  const dir = process.env.CREW_CONFIG_DIR || path.join(os.homedir(), '.config', 'crew');
  const now = readAllow(dir);
  if (!args.length || args[0] === 'status') return console.log(`Screen: ${describe(now)}`), 0;
  const next = plan(args, now);
  if (!next) return console.error('Use: screen-allow.mjs status | on [control] | off [control]'), 2;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('This must be typed by you in a Terminal window on the Mac.');
    return 1;
  }
  if (process.env.CLAUDECODE) {
    console.error('This looks like an agent\'s shell. Open a plain Terminal window and type it yourself.');
    return 1;
  }
  console.log(`Now:  ${describe(now)}\nNext: ${describe(next)}`);
  if (next.control) console.log('Control lets a paired phone click and type on this Mac.');
  const word = args[0] === 'off' ? 'off' : next.control ? 'allow control' : 'allow view';
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const typed = await new Promise((r) => {
    rl.question(`Type "${word}" to confirm: `, r);
    rl.on('close', () => r(''));
  });
  rl.close();
  if (typed.trim() !== word) return console.log('Nothing changed.'), 1;
  writeAllow(dir, next);
  console.log(`Screen: ${describe(next)}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(await main(process.argv.slice(2)));
}
