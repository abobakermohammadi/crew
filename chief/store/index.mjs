// Full-text search over the allowed parts of the brain vault. Only changed files are read again.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mkdir } from '../util.mjs';
import { hasSecret } from '../safety.mjs';

const FOLDERS = ['owner', 'projects', 'lessons', 'playbooks', 'hubs'];
const ROOT_FILES = /^(Home|MAP)\.md$|Hub\.md$/;
// Belt and braces: even inside an allowed folder these never go in.
const DENY = /(^|\/)\.|(^|[/_.-])env($|[/_.-])|secret|credential|password|keychain|token|private|customer|cookie|\.(pem|key|p8|p12)$/i;
const MAX_FILE = 200 * 1024;

export function allowedFiles(vault) {
  const out = [];
  const walk = (rel, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(path.join(vault, rel), { withFileTypes: true });
    } catch {}
    for (const e of entries) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      // Symlinks are never followed: one could point anywhere.
      if (e.isDirectory() && (rel || FOLDERS.includes(e.name)) && !DENY.test(next) && depth < 4) walk(next, depth + 1);
      else if (e.isFile() && e.name.endsWith('.md') && !DENY.test(next) && (rel || ROOT_FILES.test(e.name))) out.push(next);
    }
  };
  walk('', 0);
  return out;
}

export function createIndex({ vault, dataDir }) {
  let db = null;
  function open() {
    if (db) return db;
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    db = new DatabaseSync(path.join(mkdir(dataDir), 'index.db'));
    db.exec(`PRAGMA cache_size = -512;
      CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, stamp TEXT);
      CREATE VIRTUAL TABLE IF NOT EXISTS notes USING fts5(title, body, path UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')`);
    return db;
  }
  function refresh() {
    const d = open();
    const seen = new Map(d.prepare('SELECT path, stamp FROM files').all().map((r) => [r.path, r.stamp]));
    const drop = (p) => {
      d.prepare('DELETE FROM notes WHERE path = ?').run(p);
      d.prepare('DELETE FROM files WHERE path = ?').run(p);
    };
    let changed = 0;
    for (const rel of allowedFiles(vault)) {
      let stat;
      try {
        stat = fs.statSync(path.join(vault, rel));
      } catch {
        continue;
      }
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const old = seen.get(rel);
      seen.delete(rel);
      if (old === stamp) continue;
      drop(rel);
      d.prepare('INSERT INTO files VALUES (?, ?)').run(rel, stamp);
      changed++;
      if (stat.size > MAX_FILE) continue;
      const body = fs.readFileSync(path.join(vault, rel), 'utf8');
      // A note with a secret in it is left out whole.
      if (hasSecret(body)) continue;
      for (const part of body.split(/\n(?=#{1,3} )/)) {
        for (let i = 0; i < part.length; i += 1500) {
          d.prepare('INSERT INTO notes VALUES (?, ?, ?)').run(path.basename(rel, '.md'), part.slice(i, i + 1500), rel);
        }
      }
    }
    for (const p of seen.keys()) drop(p);
    return changed;
  }
  const STOP = new Set('the and for with that this what how are you can was have from about should would into our your its not but all any'.split(' '));
  return {
    refresh,
    search(text, limit = 6) {
      const words = [...new Set(String(text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])].filter((w) => !STOP.has(w)).slice(0, 12);
      if (!words.length) return [];
      return open().prepare('SELECT path, body FROM notes WHERE notes MATCH ? ORDER BY bm25(notes, 4.0, 1.0) LIMIT ?')
        .all(words.map((w) => `"${w}"`).join(' OR '), limit);
    },
    /** One line per project, from projects/*.md. */
    projects() {
      return allowedFiles(vault).filter((p) => /^projects\/[^/]+\.md$/.test(p)).map((p) => {
        const body = fs.readFileSync(path.join(vault, p), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
        const lines = hasSecret(body) ? [] : body.split('\n').map((l) => l.trim());
        const clean = (l = '') => l.replace(/\[\[|\]\]|\*\*/g, '').trim();
        // Dossiers say "**What it is:** ..." and sometimes "**Status:** CANCELLED"; a plain note just starts talking.
        const field = (name) => clean(lines.find((l) => name.test(l))?.replace(name, ''));
        const what = field(/^(?:[-*] )?\*\*What it (?:is|was):?\*\*:?/i) || clean(lines.find((l) => l && !/^[#>|\-![`*_]/.test(l)));
        const off = /\b(cancelled|canceled|paused|dead|archived)\b/i.exec(field(/^(?:[-*] )?\*\*Status:?\*\*:?/i));
        return { name: path.basename(p, '.md'), line: off ? `(${off[1].toLowerCase()}) ${what}` : what };
      });
    },
    close() {
      db?.close();
      db = null;
    },
  };
}
