// Words inside chats: the local transcripts, newest first, read in blocks from the end so memory stays small. A newer
// search ends the one before it. Only what was said (yours and the agent's), never tool output.
import fs from 'node:fs';
import { clip, oneLine, plain, unnote } from './text.mjs';

const HITS = 30;
const PER_CHAT = 3;
const CHATS = 200;
const LINE = 2 << 20;

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => /^(text|input_text|output_text)$/.test(p?.type)).map((p) => p.text).join(' ') : '');

/** [{role, text, at, id}] said in one transcript record (Claude Code or Codex). */
function said(r) {
  const p = r.payload;
  if (r.type === 'response_item' && p?.type === 'message' && /^(user|assistant)$/.test(p.role)) return { role: p.role === 'user' ? 'you' : 'agent', text: textOf(p.content), id: p.id };
  if ((r.type === 'user' || r.type === 'assistant') && !r.isMeta && !r.isSidechain) return { role: r.type === 'user' ? 'you' : 'agent', text: textOf(r.message?.content), id: r.uuid };
  return null;
}

/** The words around the first hit, on one line. */
function around(text, at, length) {
  const from = Math.max(0, at - 50);
  return `${from ? '…' : ''}${text.slice(from, at + length + 70).trim()}${at + length + 70 < text.length ? '…' : ''}`;
}

const CHUNK = 1 << 20;

/** The words as bytes: a letter outside plain English is any run of high bytes here, and looked at properly later. */
const pattern = (raw) => new RegExp(raw.replace(/[^\x00-\x7f]+/g, '\u0001').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('\u0001', '[\\x80-\\xff]+'), 'gi');

/** Lines that can hold the words, the newest first. Read in blocks from the end, so a found word ends the reading early. */
async function* linesWith(file, raw, signal) {
  const words = pattern(raw);
  const handle = await fs.promises.open(file);
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    let pos = (await handle.stat()).size;
    let rest = ''; // the end of a line whose start lies in an earlier block
    let skipping = false; // that line is longer than anything said
    while (pos > 0 && !signal.aborted) {
      const size = Math.min(CHUNK, pos);
      pos -= size;
      const { bytesRead } = await handle.read(buffer, 0, size, pos);
      if (bytesRead < size) return; // cut off meanwhile
      let text = buffer.latin1Slice(0, size);
      if (skipping) {
        const end = text.lastIndexOf('\n');
        if (end < 0) continue;
        text = text.slice(0, end);
        skipping = false;
      } else text += rest;
      const first = pos ? text.indexOf('\n') : -1;
      if (pos && first < 0) {
        rest = text;
      } else {
        rest = pos ? text.slice(0, first) : '';
        const found = [];
        words.lastIndex = first + 1;
        for (let m; (m = words.exec(text));) {
          const from = text.lastIndexOf('\n', m.index) + 1;
          const to = text.indexOf('\n', m.index);
          const end = to < 0 ? text.length : to;
          if (end - from <= LINE) found.push([from, end]);
          words.lastIndex = end + 1;
          if (end >= text.length) break;
        }
        for (const [from, end] of found.reverse()) yield Buffer.from(text.slice(from, end), 'latin1').toString('utf8');
      }
      if (rest.length > LINE) {
        rest = '';
        skipping = true;
      }
    }
  } finally {
    await handle.close();
  }
}

export function createSearch({ sources, tidy = String }) {
  let running = null;

  /** The latest hits of one chat, newest first. */
  async function inFile(file, needle, raw, signal) {
    const hits = [];
    try {
      for await (const line of linesWith(file, raw, signal)) {
        if (signal.aborted) break;
        let m;
        let r;
        try {
          r = JSON.parse(line);
          m = said(r);
        } catch {
          continue;
        }
        if (!m?.text || (m.role === 'you' && /^\s*[<#]/.test(m.text))) continue;
        const text = oneLine(tidy(plain(m.role === 'you' ? unnote(m.text) : m.text)));
        const at = text.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        hits.push({ role: m.role, line: around(text, at, needle.length), at: Date.parse(r.timestamp) || 0, ...(m.id ? { message: m.id } : {}) });
        if (hits.length >= PER_CHAT) break;
      }
    } catch {}
    return hits;
  }

  return async function search({ q, signal }) {
    running?.abort();
    const mine = (running = new AbortController());
    const stop = signal ? AbortSignal.any([signal, mine.signal]) : mine.signal;
    const needle = oneLine(String(q || '')).trim().toLowerCase().slice(0, 100);
    if (needle.length < 2) return { hits: [] };
    const raw = JSON.stringify(needle).slice(1, -1);
    const chats = [];
    for (const s of await sources()) {
      try {
        chats.push({ ...s, mtime: fs.statSync(s.file).mtimeMs });
      } catch {}
    }
    const hits = [];
    for (const chat of chats.sort((a, b) => b.mtime - a.mtime).slice(0, CHATS)) {
      if (stop.aborted || hits.length >= HITS) break;
      for (const h of await inFile(chat.file, needle, raw, stop)) hits.push({ agent: chat.agentId, title: clip(chat.title || ''), project: chat.project, ...h });
    }
    return { hits: hits.slice(0, HITS), ...(stop.aborted ? { stopped: true } : {}) };
  };
}
