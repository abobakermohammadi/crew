// One room on disk: an append-only journal plus a snapshot, owner-only. One line is one transaction:
// it is on disk before anything acts on it, and a torn last line is simply thrown away.
import fs from 'node:fs';
import path from 'node:path';
import { mask } from '../chief/safety.mjs';

const BY_ID = ['tasks', 'ideas', 'results', 'reused', 'cards'];
const KEEP_MESSAGES = 1000;

export const maskDeep = (v) =>
  typeof v === 'string' ? mask(v)
    : Array.isArray(v) ? v.map(maskDeep)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x)])) : v;

export function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(`${file}.tmp`, 'w', 0o600);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(`${file}.tmp`, file);
}

export const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

/** ops: ['set', [key, ...], value] or ['msg', message]. Changed things carry the revision `rev`. */
function apply(state, seq, at, ops) {
  for (const [op, a, b] of ops) {
    if (op === 'msg') {
      state.messages.push({ ...a, rev: seq });
      if (state.messages.length > KEEP_MESSAGES) state.messages.splice(0, state.messages.length - KEEP_MESSAGES);
      continue;
    }
    let target = state;
    for (const key of a.slice(0, -1)) target = target[key] ??= {};
    if (b === null) delete target[a.at(-1)];
    else target[a.at(-1)] = b;
    if (BY_ID.includes(a[0]) && state[a[0]][a[1]]) state[a[0]][a[1]].rev = seq;
  }
  state.rev = seq;
  if (state.plan) state.plan.rev = String(seq);
  state.updatedAt = at;
}

export function createRoomStore(dir, { snapshotEvery = 100 } = {}) {
  const journal = path.join(dir, 'journal.jsonl');
  const snapshot = path.join(dir, 'snapshot.json');
  let state = readJson(snapshot) || null;
  let size = 0;
  let since = 0;

  let text = Buffer.alloc(0);
  try {
    text = fs.readFileSync(journal);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  for (let end = text.indexOf(10); end !== -1; end = text.indexOf(10, size)) {
    // A newline terminates a complete transaction. Never discard later records on corruption.
    const e = JSON.parse(text.subarray(size, end).toString('utf8'));
    size = end + 1;
    if (e.init) state ??= { ...e.init, rev: e.seq };
    if (state && e.seq > state.rev) apply(state, e.seq, e.at, e.ops);
    since++;
  }
  if (size < text.length) fs.truncateSync(journal, size); // the torn tail would swallow the next line

  function append(entry) {
    const line = Buffer.from(`${JSON.stringify(entry)}\n`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const fd = fs.openSync(journal, 'a', 0o600);
    try {
      fs.writeFileSync(fd, line);
      fs.fsyncSync(fd);
    } catch (e) {
      try {
        fs.ftruncateSync(fd, size);
      } catch {}
      throw e;
    } finally {
      fs.closeSync(fd);
    }
    size += line.length;
    return JSON.parse(line); // what was written is what gets applied: no shared objects
  }

  return {
    get state() {
      return state;
    },
    init(first, at) {
      const e = append({ seq: 1, at, init: maskDeep(first), ops: [] });
      state = { ...e.init, rev: 1 };
    },
    commit(ops, at) {
      if (!ops.length) return;
      const e = append({ seq: state.rev + 1, at, ops: maskDeep(ops) });
      apply(state, e.seq, e.at, e.ops);
      if (++since < snapshotEvery) return;
      try {
        writePrivate(snapshot, JSON.stringify(state));
        fs.truncateSync(journal, 0); // a crash before this line is fine: old lines have old numbers
        size = 0;
        since = 0;
      } catch {} // the journal still has everything
    },
  };
}
