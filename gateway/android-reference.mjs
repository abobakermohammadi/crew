// Fills android-kit/reference with the Swift files STEPS.md names, and only those, so whoever builds the Android
// app can read them. Nothing personal goes along: one private name, address, mail, key or token and nothing is written.
// Run by desktop/release-server.sh and windows/pack.mjs: node gateway/android-reference.mjs <kit folder>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { secretIn } from './projects/scan.mjs';

const APPLE = path.join(import.meta.dirname, '..', 'apple');

/** The files STEPS.md names as `reference/Folder/Name.swift`. */
export const named = (steps) => [...new Set([...String(steps).matchAll(/reference\/([A-Za-z0-9+_/-]+\.swift)/g)].map((m) => m[1]))].sort();

/** The words that mean this owner, found at run time: nothing personal is written down here. */
export function privateWords(env = process.env) {
  const git = (key) => {
    try {
      return execFileSync('git', ['config', '--global', key], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return '';
    }
  };
  const words = [os.userInfo().username, path.basename(os.homedir()), os.hostname().split('.')[0], git('user.email'),
    ...git('user.name').split(/\s+/), ...String(env.CREW_PRIVATE_WORDS || '').split(',')];
  // Ordinary words a computer or account may be called.
  const plain = new Set(['admin', 'user', 'users', 'runner', 'root', 'macbook', 'home', 'local', 'test', 'crew']);
  return [...new Set(words.map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 4 && !plain.has(w)))];
}

/** Why this text must not leave, or null. */
export function privateIn(text, words) {
  const low = text.toLowerCase();
  if (words.some((w) => low.includes(w))) return 'a private name';
  if (/\b(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/.test(text)) return 'a private address';
  if (/\b[a-z0-9-]+\.[a-z0-9-]+\.ts\.net\b/i.test(text)) return 'a private address';
  if (/\/(Users|home)\/[a-z][\w.-]+\//i.test(text)) return 'a home folder';
  if (/[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(text)) return 'a mail address';
  if (/crew:\/\/pair\?d=[A-Za-z0-9_-]{20,}/.test(text)) return 'a pairing token';
  if (/(token|secret|key|password)\w*\s*[:=]\s*["'][A-Za-z0-9+/_=-]{24,}["']/i.test(text)) return 'a key or token';
  for (const line of text.split('\n')) if (secretIn(line)) return 'a key or token';
  return null;
}

/** Writes `<kit>/reference`. Throws, leaving no reference folder, when a file is missing or holds something private. */
export function fillReference(kit, { apple = APPLE, steps, words = privateWords() } = {}) {
  const dest = path.join(kit, 'reference');
  fs.rmSync(dest, { recursive: true, force: true });
  const list = named(steps ?? fs.readFileSync(path.join(kit, 'STEPS.md'), 'utf8'));
  const files = list.map((name) => {
    if (name.includes('..')) throw new Error(`Not a file of the app: ${name}`);
    const text = fs.readFileSync(path.join(apple, name), 'utf8');
    const why = privateIn(name + '\n' + text, words);
    if (why) throw new Error(`Refused: ${name} holds ${why}.`);
    return [name, text];
  });
  for (const [name, text] of files) {
    const to = path.join(dest, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
  }
  return list;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(`Android kit: ${fillReference(path.resolve(process.argv[2] || path.join(import.meta.dirname, '..', 'android-kit'))).length} reference files.`);
  } catch (e) {
    console.error(`Android kit goes without reference files. ${e.message}`);
    process.exit(1);
  }
}
