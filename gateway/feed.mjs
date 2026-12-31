// The feed: what agents chose to show. Sources are the share tool, Phone Deck's inbox (read only),
// files sent with SendUserFile, and pull request or artifact links agents made. Nothing else.
// It does no work until somebody opens it.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { webUrl } from './hands.mjs';
import { readImage } from './images.mjs';
import { baseName, cut, oneLine, plain } from './text.mjs';

const KEEP = 500;
const AGE = 30 * 24 * 3600_000;
const COPIES = 200 * 1024 * 1024;
const MAX_SAVED = 500;
const THUMBS = 50 * 1024 * 1024;
const FIRST_READ = 1024 * 1024;
const WORTH = /SendUserFile|gh pr create|rtifact|publish_(version|files)/;
const PR = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
const ARTIFACT = /https:\/\/claude\.ai\/(?:code\/)?artifacts?\/[\w-]+/;
const hash = (s) => crypto.createHash('sha256').update(s).digest('base64url').slice(0, 20);
const KINDS = new Set(['idea', 'result', 'question', 'image', 'link']);

export function createFeed({ dir, deckDir, env, tidy, refreshMs = 5000 }) {
  const indexFile = path.join(dir, 'feed.json');
  const copies = path.join(dir, 'feed-images');
  const thumbs = path.join(dir, 'feed-thumbs');
  for (const d of [copies, thumbs]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  let items = null; // loaded on first use
  let dirty = false;
  let scannedAt = 0;
  const offsets = new Map(); // transcript -> bytes read
  const calls = new Map(); // tool use id -> what it was, until its result
  const inbox = path.join(deckDir || dir, 'inbox'); // deckDir: tests' stand-in deck only

  const load = () => {
    if (items) return items;
    items = new Map();
    try {
      for (const i of JSON.parse(fs.readFileSync(indexFile, 'utf8'))) items.set(i.id, i);
    } catch {}
    return items;
  };
  const clean = (s, n) => cut(tidy(plain(s)).trim(), n);
  const ourCopy = (item) => item.image && path.dirname(item.image) === copies;
  const forget = (item) => {
    if (ourCopy(item)) fs.rmSync(item.image, { force: true });
    for (const name of [`${item.id}.jpg`, `${item.id}.card.jpg`]) fs.rmSync(path.join(thumbs, name), { force: true });
  };

  // Saved items are the person's: they never expire and do not count against the other limits.
  function trim() {
    const sorted = [...load().values()].filter((i) => !i.saved).sort((a, b) => b.at - a.at);
    let bytes = 0;
    sorted.forEach((item, i) => {
      if (i >= KEEP || Date.now() - item.at > AGE) {
        forget(item);
        items.delete(item.id);
        dirty = true;
        return;
      }
      if (ourCopy(item) && (bytes += item.size || 0) > COPIES) {
        fs.rmSync(item.image, { force: true });
        delete item.image;
        dirty = true;
      }
    });
  }
  function save() {
    if (!dirty) return;
    trim();
    fs.writeFileSync(`${indexFile}.tmp`, JSON.stringify([...items.values()]), { mode: 0o600 });
    fs.renameSync(`${indexFile}.tmp`, indexFile);
    dirty = false;
  }

  /** Keeps a private copy of a picture, so later changes to the original do not matter. */
  function keep(id, file) {
    const picture = readImage(file);
    const to = path.join(copies, `${id}.${picture.ext}`);
    fs.writeFileSync(to, picture.data, { mode: 0o600 });
    return { image: to, size: picture.data.length, ...(picture.w ? { w: picture.w, h: picture.h } : {}) };
  }

  function put(id, fields, who) {
    if (load().has(id)) return null;
    const item = {
      id,
      at: Math.round(fields.at || Date.now()),
      kind: KINDS.has(fields.kind) ? fields.kind : 'result',
      title: cut(oneLine(clean(fields.title, 400)), 120) || 'Shared',
      ...(fields.text ? { text: clean(fields.text, 2000) } : {}),
      ...(fields.url ? { url: fields.url } : {}),
      ...(fields.picture || {}),
      ...(who.agentId ? { agentId: who.agentId } : {}),
      project: cut(oneLine(clean(who.project, 80)), 60) || 'no folder',
      by: cut(oneLine(clean(who.by, 60)), 40) || 'agent',
      ...(who.worker ? { worker: cut(oneLine(clean(who.worker, 60)), 40) } : {}),
    };
    items.set(id, item);
    dirty = true;
    return item;
  }

  function readInbox() {
    let names = [];
    try {
      names = fs.readdirSync(inbox);
    } catch {
      return;
    }
    for (const name of names) {
      const id = `in-${hash(name)}`;
      if (load().has(id) || !/^[\w.-]+$/.test(name) || name.startsWith('.')) continue;
      try {
        const folder = path.join(inbox, name);
        if (!fs.lstatSync(folder).isDirectory()) continue;
        const d = JSON.parse(fs.readFileSync(path.join(folder, 'item.json'), 'utf8'));
        if (Date.now() - d.at > AGE) continue;
        let picture = null;
        if (typeof d.image === 'string' && d.image === path.basename(d.image)) {
          try {
            const found = readImage(path.join(folder, d.image));
            picture = { image: path.join(folder, d.image), ...(found.w ? { w: found.w, h: found.h } : {}) };
          } catch {}
        }
        const url = webUrl(d.url);
        put(id, { at: d.at, kind: picture ? 'image' : url ? 'link' : 'idea', title: d.title || d.text, text: d.title ? d.text : '', url, picture },
          { project: baseName(d.path), by: d.from || 'Phone Deck' });
      } catch {}
    }
  }

  function sent(call, at, who) {
    for (const [i, file] of (Array.isArray(call.input.files) ? call.input.files : []).slice(0, 8).entries()) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) continue;
      const id = `tx-${hash(`${call.id}:${i}`)}`;
      if (load().has(id)) continue;
      let picture = null;
      if (/\.(png|jpe?g|gif|webp)$/i.test(file)) {
        try {
          picture = keep(id, file);
        } catch {}
      }
      put(id, { at, kind: picture ? 'image' : 'result', title: call.input.caption || path.basename(file), text: call.input.caption ? path.basename(file) : '', picture }, who);
    }
  }
  function link(url, title, at, who) {
    put(`ln-${hash(url)}`, { at, kind: 'link', title, url }, who);
  }

  function record(r, who) {
    const at = Date.parse(r.timestamp) || Date.now();
    if (Date.now() - at > AGE) return;
    if (r.type === 'assistant') {
      for (const p of Array.isArray(r.message?.content) ? r.message.content : []) {
        if (p?.type !== 'tool_use') continue;
        const pr = p.name === 'Bash' && String(p.input?.command).includes('gh pr create');
        if (p.name === 'SendUserFile' || pr || /artifact|publish_(version|files)/i.test(p.name)) {
          calls.set(p.id, { id: p.id, name: p.name, pr, input: p.input || {} });
          if (calls.size > 200) calls.delete(calls.keys().next().value);
        }
      }
    } else if (r.type === 'user' && Array.isArray(r.message?.content)) {
      for (const p of r.message.content) {
        const call = p?.type === 'tool_result' && calls.get(p.tool_use_id);
        if (!call) continue;
        calls.delete(p.tool_use_id);
        if (p.is_error) continue;
        if (call.name === 'SendUserFile') sent(call, at, who);
        else {
          const found = (call.pr ? PR : ARTIFACT).exec(JSON.stringify(p.content));
          if (found) link(found[0], call.pr ? 'Pull request' : call.input.title || 'Artifact', at, who);
        }
      }
    } else if (r.type === 'event_msg' && r.payload?.item?.type === 'CommandExecution') {
      const { command, aggregated_output: output, exit_code: code } = r.payload.item;
      if (!code && String(command).includes('gh pr create')) {
        const found = PR.exec(String(output));
        if (found) link(found[0], 'Pull request', at, who);
      }
    }
  }

  function readTranscript(file, who) {
    let fd;
    try {
      const size = fs.statSync(file).size;
      let from = offsets.get(file) ?? Math.max(0, size - FIRST_READ);
      if (size < from) from = 0;
      if (size === from) return offsets.set(file, size);
      fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(Math.min(size - from, 4 * FIRST_READ));
      const data = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, from));
      const end = data.lastIndexOf(10);
      // A line longer than the buffer is skipped rather than waited for.
      offsets.set(file, end < 0 ? (data.length === buf.length ? from + data.length : from) : from + end + 1);
      for (const line of data.toString('utf8', 0, Math.max(end, 0)).split('\n')) {
        // Results of calls we are waiting for must be read even though they do not name the tool.
        if (!WORTH.test(line) && !(calls.size && line.includes('tool_result'))) continue;
        try {
          record(JSON.parse(line), who);
        } catch {}
      }
    } catch {
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  /** sources: [{file, agentId, project, by, worker}] */
  function refresh(sources) {
    if (Date.now() - scannedAt < refreshMs) return;
    scannedAt = Date.now();
    load();
    readInbox();
    for (const s of sources) readTranscript(s.file, s);
    save();
  }

  const show = ({ image, size, saved, ...item }) => ({ ...item, hasImage: !!image, saved: !!saved });

  // Smaller copies, made once: a thumbnail for lists and a card that fills a phone screen.
  function smaller(item, card) {
    const out = path.join(thumbs, `${item.id}${card ? '.card' : ''}.jpg`);
    if (fs.existsSync(out)) return fs.readFileSync(out);
    const { w, h } = readImage(item.image); // checked before anything else opens it
    // A card is never blown up past the original.
    const side = card ? Math.min(1200, Math.max(w || 0, h || 0) || 1200) : 360;
    const quality = card ? ['-s', 'formatOptions', '80'] : [];
    return new Promise((resolve, reject) => {
      execFile('sips', ['-s', 'format', 'jpeg', ...quality, '-Z', String(side), item.image, '--out', out], { env, timeout: 20_000 }, (error) => {
        if (error || !fs.existsSync(out)) return reject(new Failure(500, 'Could not make a small picture.'));
        fs.chmodSync(out, 0o600);
        const all = fs.readdirSync(thumbs).map((n) => ({ file: path.join(thumbs, n), st: fs.statSync(path.join(thumbs, n)) }))
          .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
        let bytes = 0;
        const data = fs.readFileSync(out);
        for (const t of all) if ((bytes += t.st.size) > THUMBS) fs.rmSync(t.file, { force: true });
        resolve(data);
      });
    });
  }

  return {
    refresh,
    share({ title, text, image_path: imagePath, url, kind }, who) {
      if (typeof title !== 'string' || !title.trim()) throw new Failure(400, 'Give it a title.');
      const id = `sh-${crypto.randomBytes(12).toString('base64url')}`;
      let picture = null;
      if (imagePath !== undefined) {
        if (typeof imagePath !== 'string' || !path.isAbsolute(imagePath)) throw new Failure(400, 'image_path must be a full path.');
        load();
        picture = keep(id, imagePath);
      }
      const link = url === undefined ? null : webUrl(url);
      if (url !== undefined && !link) throw new Failure(400, 'url must be an http or https address.');
      put(id, { title, text: typeof text === 'string' ? text : '', url: link, picture, kind: ['idea', 'result', 'question'].includes(kind) ? kind : picture ? 'image' : link ? 'link' : 'result' }, who);
      save();
      return { ok: true, id };
    },
    keepForever({ id, on }) {
      const item = load().get(String(id));
      if (!item) throw new Failure(404, 'That is not in the feed any more.');
      if (typeof on !== 'boolean') throw new Failure(400, 'Say on or off.');
      if (on && !item.saved && [...items.values()].filter((i) => i.saved).length >= MAX_SAVED) throw new Failure(409, 'You have saved as many as fit.');
      // Phone Deck may delete its own copy, so a saved picture becomes ours.
      if (on && item.image && !ourCopy(item)) {
        try {
          Object.assign(item, keep(item.id, item.image));
        } catch {}
      }
      if (on) item.saved = true;
      else delete item.saved;
      dirty = true;
      save();
      return { ok: true };
    },
    /** Names the sub-agent behind a share, once its transcript shows it. */
    attribute(id, { worker, agentId }) {
      const item = load().get(id);
      if (!item || !worker) return;
      item.worker = cut(oneLine(clean(worker, 60)), 40);
      if (agentId) item.agentId = agentId;
      dirty = true;
      save();
    },
    page({ before, limit, saved }) {
      const n = Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 50);
      const cursor = /^(\d+):([\w-]+)$/.exec(before || '');
      const sorted = [...load().values()].filter((i) => !saved || i.saved).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
      const from = cursor ? sorted.findIndex((i) => i.at < +cursor[1] || (i.at === +cursor[1] && i.id > cursor[2])) : 0;
      const page = from < 0 ? [] : sorted.slice(from, from + n);
      const last = page.at(-1);
      return { items: page.map(show), ...(last && from + n < sorted.length ? { next: `${last.at}:${last.id}` } : {}) };
    },
    async image({ id, size }) {
      const item = load().get(String(id));
      if (!item?.image) throw new Failure(404, 'There is no picture for that.');
      // Pictures may only come from our own copies or from inside Phone Deck's inbox.
      let real;
      try {
        real = path.join(fs.realpathSync(path.dirname(item.image)), path.basename(item.image));
      } catch {
        throw new Failure(404, 'That picture is gone.');
      }
      const inside = [copies, inbox].some((root) => fs.existsSync(root) && real.startsWith(fs.realpathSync(root) + path.sep));
      if (!inside) throw new Failure(404, 'That picture is gone.');
      if (size === 'full') {
        const { data, type } = readImage(item.image);
        return { data, type };
      }
      return { data: await smaller(item, size === 'card'), type: 'image/jpeg' };
    },
  };
}
