import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
export const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url').slice(0, 24);
export const cut = (s, n) => ((s = String(s ?? '')).length > n ? s.slice(0, n - 1) + '…' : s);
export const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const normal = (s) => oneLine(s).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '');
/** Rough and on the high side; bytes, so non-Latin scripts are not undercounted. */
export const tokens = (s) => Math.ceil(Buffer.byteLength(String(s ?? '')) / 3);
export const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA');
/** "18:00", with the day in front when it is not today. */
export function clockOf(ms, now = Date.now()) {
  const at = new Date(ms);
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return dayOf(ms) === dayOf(now) ? time : `${at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')} ${time}`;
}

export function mkdir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
export function writeFile(file, data) {
  mkdir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
export const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 1));
export function appendLine(file, value) {
  mkdir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(value) + '\n', { mode: 0o600 });
}
export function readLines(file) {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {}
  return raw.split('\n').flatMap((l) => {
    try {
      return l ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
}

/** The full path of a program on this PATH, or null. */
export function findTool(name, env) {
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    const file = path.join(dir, name);
    try {
      if (dir) return fs.accessSync(file, fs.constants.X_OK), file;
    } catch {}
  }
  return null;
}
