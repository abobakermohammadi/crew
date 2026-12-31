// Messages to a chat that is still answering: taken at once, kept in order (also over a restart) and sent by
// themselves when the answer is done. Until then the owner can change one or take it back.
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { MAX_ATTACHED } from './attach.mjs';

const EVERY = 2000;
const SETTLE = 6000; // after a send, long enough for the chat to show that it is answering
const DAY = 24 * 3600_000;
const MOST = 20; // per chat

/** `deliver(item)` sends one; `ready(agentId)` -> true, false (still answering) or null (not there just now). */
export function createQueue({ dir, ready, deliver, onChange = () => {}, everyMs = EVERY, settleMs = SETTLE, now = Date.now }) {
  const file = path.join(dir, 'queue.json');
  let items = [];
  let done = []; // ids already sent: the same request never goes out twice
  let withdrawn = []; // never report a removed item as delivered
  try {
    ({ items = [], done = [], withdrawn = [] } = JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {}
  const uncertain = 'Not sure it arrived. Check the chat before removing this message.';
  // A restart between dispatch and acknowledgement must never replay a possibly delivered turn.
  function markUncertain(item) {
    delete item.sending;
    item.uncertain = true;
    item.failed = uncertain;
  }
  for (const item of items) if (item.sending) markUncertain(item);
  const inFlight = (agent) => items.some(i => i.agent === agent && i.sending);
  const hold = new Map(); // agent -> not before
  let timer = null;
  let working = false;

  function save() {
    done = done.slice(-200);
    withdrawn = withdrawn.slice(-200);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ items, done, withdrawn }), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    onChange();
  }
  const runnable = () => {
    const seen = new Set();
    for (const i of items) {
      if (seen.has(i.agent)) continue;
      if (!i.failed) return true;
      seen.add(i.agent);
    }
    return false;
  };
  const watch = () => {
    if (timer || !runnable()) return;
    timer = setInterval(() => tick().catch(() => {}), everyMs);
    timer.unref();
  };
  const rest = () => {
    if (runnable()) return;
    clearInterval(timer);
    timer = null;
  };

  // The timer and Send now claim the same item synchronously, before looking up the chat.
  async function dispatch(item, immediate) {
    if (inFlight(item.agent)) throw new Failure(409, 'Another message is being sent right now.');
    item.sending = true;
    try { save(); } catch (e) { delete item.sending; throw e; }
    try {
      await deliver(item, immediate);
      items = items.filter(i => i !== item);
      done.push(item.id);
      hold.set(item.agent, now() + settleMs);
      return { ok: true };
    } catch (e) {
      delete item.sending;
      if (e?.ambiguous) markUncertain(item);
      else if (e?.status === 409 && /still answering/i.test(e.message)) hold.set(item.agent, now() + settleMs);
      else item.failed = e instanceof Failure ? e.message : 'It could not be sent.';
      if (immediate) throw e;
    } finally {
      save();
      watch();
      rest();
    }
  }

  async function tick() {
    if (working) return;
    working = true;
    try {
      const heads = new Map();
      for (const i of items) if (!heads.has(i.agent)) heads.set(i.agent, i);
      for (const item of heads.values()) {
        // One that did not go stays where it is, and holds the ones behind it: order matters.
        const blocked = () => item.failed || inFlight(item.agent) || now() < (hold.get(item.agent) || 0);
        if (blocked()) continue;
        const state = await ready(item.agent);
        if (!items.includes(item) || blocked()) continue;
        if (state === null && now() - item.at > DAY) {
          item.failed = 'That chat is not there any more.';
          save();
        }
        if (state === true) await dispatch(item);
      }
    } finally {
      working = false;
      rest();
    }
  }
  watch();

  // A snapshot has names and opaque picture references only. Originals are fetched on Change.
  function view({ id, text, at, failed, files, sending, uncertain, emptyCaption }, preview) {
    const row = { id, text: emptyCaption ? '' : text, at };
    if (uncertain) row.uncertain = true;
    if (failed) row.failed = failed;
    if (sending) row.sending = true;
    if (files?.length) {
      row.files = files.length;
      row.names = files.map(f => path.basename(f.path).slice(2));
      if (preview) row.images = files.flatMap((file, i) => {
        const picture = file.image && preview(file.path);
        return picture ? [{ ...picture, name: row.names[i] }] : [];
      });
    }
    return row;
  }
  const must = (agent, id) => {
    const item = items.find((i) => i.id === id && i.agent === agent);
    if (!item) throw new Failure(404, done.includes(id) ? 'It has been sent already.' : 'That message is not waiting.');
    if (item.sending) throw new Failure(409, 'It is being sent right now.');
    return item;
  };

  return {
    tick,
    inFlight,
    has: (agent) => items.some((i) => i.agent === agent),
    waiting: (id, agent) => items.some(i => i.id === id && (agent === undefined || i.agent === agent)),
    knows: (id) => done.includes(id) || withdrawn.includes(id) || items.some((i) => i.id === id),
    count: (agent) => items.reduce((n, i) => n + (i.agent === agent), 0),
    of: (agent, preview) => items.filter((i) => i.agent === agent).map(item => view(item, preview)),
    attachment(agent, id, index) {
      const item = must(agent, id);
      const file = Number.isInteger(index) && item.files?.[index];
      if (!file) throw new Failure(404, 'That file is not waiting.');
      const root = path.join(dir, 'attachments'), folder = path.join(root, id);
      let fd;
      try {
        if (!/^[\w-]{8,64}$/.test(id) || path.dirname(file.path) !== folder ||
            fs.lstatSync(root).isSymbolicLink() || fs.lstatSync(folder).isSymbolicLink()) throw new Error();
        fd = fs.openSync(file.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || !st.size || st.size > MAX_ATTACHED) throw new Error();
        return { data: fs.readFileSync(fd), type: 'application/octet-stream' };
      } catch {
        throw new Failure(404, 'That file could not be read. The message is still waiting.');
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
    },
    add(item) {
      if (items.filter((i) => i.agent === item.agent).length >= MOST) throw new Failure(429, 'Enough is waiting for this chat already.');
      items.push({ ...item, at: now() });
      try { save(); } catch (e) { items.pop(); throw e; }
      watch();
    },
    change({ agent, id, text, remove, edit, now: sendNow, interrupt }) {
      if (sendNow === true && done.includes(id)) return { ok: true };
      const item = must(agent, id);
      if (item.uncertain && (remove !== true || edit === true)) throw new Failure(409, uncertain);
      const previous = items, removed = withdrawn, original = { ...item };
      if (remove === true) {
        items = items.filter((i) => i !== item);
        withdrawn = [...withdrawn, id]; // a late retry of the original POST cannot put a withdrawn message back
      } else if (sendNow === true) {
        return dispatch(item, { interrupt: interrupt === true });
      } else {
        if (typeof text !== 'string' || !text.trim()) throw new Failure(400, 'Say something first.');
        item.text = text.trim();
        delete item.emptyCaption;
        delete item.failed; // changed by the owner: tried again
      }
      try { save(); } catch (e) {
        items = previous;
        withdrawn = removed;
        Object.assign(item, original);
        throw e;
      }
      watch();
      rest();
      return { ok: true, queued: this.of(agent) };
    },
    close() {
      clearInterval(timer);
      timer = null;
    },
  };
}
