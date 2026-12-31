// The connectors the owner already has in Claude, Codex, OpenCode and Antigravity: names and addresses only.
// Keys, headers, environment values and command arguments are never kept or returned.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defaultResolver } from './projects/cli.mjs';
import { catalog } from '../plugins/catalog.mjs';

/** An address without anything that could be a key: no user, query or fragment; a long random part drops the path. */
export function plainAddress(value) {
  try {
    const u = new URL(String(value));
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    const secret = u.pathname.split('/').some((part) => part.length >= 24 || /^(?:sk-|ghp_|github_pat_|xox[baprs]-)/i.test(part));
    return u.origin + (secret || u.pathname === '/' ? '' : u.pathname);
  } catch {
    return null;
  }
}

/** `claude mcp list`: "name: address (HTTP) - ✓ Connected", including `claude.ai <Name>` lines. */
export function fromClaude(text) {
  const out = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || /^checking\b/i.test(line)) continue;
    let m = /^(.{1,80}?):\s+(.+?)\s+-\s+(?:[✓✔✗✘!⚠⏸]\s*)?([A-Za-z][A-Za-z ]{2,40})\b.*$/u.exec(line);
    if (m) {
      out.push({ name: m[1].trim(), url: plainAddress(m[2].split(' ')[0]), state: m[3].trim() });
      continue;
    }
    m = /^(.{1,80}?):\s+(https?:\/\/\S+)(?:\s+\([^)]+\))?\s*$/u.exec(line);
    if (m) out.push({ name: m[1].trim(), url: plainAddress(m[2]), state: 'Connected' });
  }
  return out;
}

/** Codex's config.toml: the section names, and of their lines only `url`. */
export function fromCodex(text) {
  const out = [];
  let now = null;
  for (const line of String(text).split('\n')) {
    const head = /^\s*\[(.*)\]\s*$/.exec(line);
    if (head) {
      const m = /^mcp_servers\.(?:"([^"]{1,80})"|([\w-]{1,80}))$/.exec(head[1]);
      now = m ? { name: m[1] || m[2], url: null, state: '' } : null;
      if (now) out.push(now);
    } else if (now) {
      const url = /^\s*url\s*=\s*["']([^"']+)["']/.exec(line);
      if (url) now.url = plainAddress(url[1]);
      if (/^\s*enabled\s*=\s*false/.test(line)) now.state = 'Off';
    }
  }
  return out;
}

/** OpenCode's `mcp` and Antigravity's `mcpServers`. */
export function fromJson(text) {
  let data;
  try {
    // Comments and trailing commas are allowed in these files; strings (addresses have //) are kept.
    data = JSON.parse(String(text).replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s) => s || '').replace(/,(\s*[}\]])/g, '$1'));
  } catch {
    return [];
  }
  return Object.entries(data?.mcp || data?.mcpServers || {}).map(([name, v]) => ({ name, url: plainAddress(v?.url || v?.serverUrl), state: v?.enabled === false || v?.disabled === true ? 'Off' : '' }));
}

const read = (file) => {
  try {
    return fs.statSync(file).size < 1024 * 1024 ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
};

// "plugin:marketing:amplitude" is shown as "Amplitude"; a two-letter word stays capitals ("amplitude-eu": "Amplitude EU").
const titleWord = (w) => (w.length <= 2 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1));
const cleanLabel = (raw) => {
  const plugin = /^plugin:[^:]+:/i.test(String(raw));
  const text = String(raw)
    .replace(/^claude\.ai\s+/i, '')
    .replace(/^plugin:[^:]+:/i, '')
    .replace(/(?:\s+|[-_])mcp$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plugin ? text.replace(/[-_]+/g, ' ').split(' ').map(titleWord).join(' ') : text;
};

const matchCatalog = (cleaned, url) => {
  const low = cleaned.toLowerCase();
  const norm = low.replace(/[^a-z0-9]+/g, '');
  const normUrl = url ? url.replace(/\/$/, '') : null;
  if (normUrl) return catalog.find((c) => c.url.replace(/\/$/, '') === normUrl);
  return catalog.find((c) =>
    c.id === low ||
    c.name.toLowerCase() === low ||
    c.name.toLowerCase().replace(/[^a-z0-9]+/g, '') === norm);
};

export async function findConnectors(config, { run } = {}) {
  const { home, env } = config;
  run ??= () => new Promise((done) => {
    const cli = defaultResolver(config)('claude');
    if (!cli) return done('');
    execFile(cli.cmd, [...(cli.pre || []), 'mcp', 'list'], { env, cwd: home, timeout: 45_000, maxBuffer: 1024 * 1024 }, (e, out) => done(out || ''));
  });
  const lists = [
    ['Claude', fromClaude(await run())],
    ['Codex', fromCodex(read(path.join(home, '.codex', 'config.toml')))],
    ['OpenCode', ['opencode.json', 'opencode.jsonc'].flatMap((f) => fromJson(read(path.join(home, '.config', 'opencode', f))))],
    ['Antigravity', fromJson(read(path.join(home, '.gemini', 'config', 'mcp_config.json')))],
  ];
  const byKey = new Map();
  for (const [from, list] of lists) {
    for (const item of list) {
      const rawName = item.name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 50);
      if (!rawName || rawName === 'crew-plugins' || byKey.size >= 100) continue;
      const stripped = cleanLabel(rawName);
      const changed = stripped !== rawName;
      const cat = matchCatalog(stripped || rawName, item.url);
      const useCatName = Boolean(cat && (changed || (item.url && cat.url.replace(/\/$/, '') === item.url.replace(/\/$/, ''))));
      const name = useCatName ? cat.name : (stripped || rawName);
      const url = item.url || (useCatName ? cat.url : null);
      const key = useCatName ? cat.id : (url || name.toLowerCase().replace(/[^a-z0-9]+/g, '') || rawName.toLowerCase());
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.sources.includes(from)) existing.sources.push(from);
        if (from === 'Claude') existing.from = 'Claude';
        if (!existing.url && url) existing.url = url;
        if (useCatName) {
          existing.name = cat.name;
          existing.oneClick = cat.oneClick;
          existing.keyUrl = cat.keyUrl;
          existing.keyHint = cat.keyHint;
          existing.source = cat.source;
          existing.guide = cat.guide;
        }
        if ((item.state === 'Connected' || item.state === '') && existing.state && existing.state !== 'Connected') {
          existing.state = item.state || 'Connected';
        }
      } else {
        byKey.set(key, {
          id: crypto.createHash('sha256').update(key).digest('hex').slice(0, 16),
          name,
          url,
          from,
          sources: [from],
          state: item.state,
          ...(cat ? { oneClick: cat.oneClick, keyUrl: cat.keyUrl, keyHint: cat.keyHint, source: cat.source, guide: cat.guide } : {}),
        });
      }
    }
  }
  return [...byKey.values()].sort((a, b) => (a.from === 'Claude' ? 0 : 1) - (b.from === 'Claude' ? 0 : 1));
}
