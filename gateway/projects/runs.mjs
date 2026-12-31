// What Crew itself started, so it knows those sessions again: <id>.json says what was run, and
// <id>.jsonl keeps the CLI's own JSON output, which carries the session id it was given.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const KEEP = 60;
const HEAD = 16 * 1024;

export function createRuns(dir) {
  const meta = (id) => path.join(dir, `${id}.json`);
  const log = (id) => path.join(dir, `${id}.jsonl`);
  const write = (id, data) => fs.writeFileSync(meta(id), JSON.stringify(data), { mode: 0o600 });

  function sessionOf(id, record) {
    if (record.sessionId) return record.sessionId;
    let text = '';
    try {
      const fd = fs.openSync(log(id), 'r');
      const buf = Buffer.alloc(HEAD);
      text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, HEAD, 0));
      fs.closeSync(fd);
    } catch {}
    // OpenCode puts sessionID on every event; Codex says thread_id when the thread starts.
    const found = /"(?:sessionID|thread_id|session_id)"\s*:\s*"([A-Za-z0-9_-]{8,80})"/.exec(text)?.[1];
    if (found) write(id, { ...record, sessionId: found });
    return found;
  }

  return {
    log,
    /** Takes a run's output as it comes and keeps only its rate limit lines. */
    note() {
      let rest = '';
      return (data) => {
        const lines = (rest + data).split('\n');
        rest = lines.pop().slice(-HEAD);
        const kept = lines.filter((l) => l.includes('"rate_limit_event"'));
        if (!kept.length) return;
        try {
          fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
          const file = path.join(dir, 'resumed.jsonl');
          fs.appendFileSync(file, `${kept.join('\n')}\n`, { mode: 0o600 });
        } catch {}
      };
    },
    create(record) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const id = crypto.randomUUID();
      write(id, { ...record, at: Date.now() });
      return id;
    },
    /** The session id of one run, as soon as its output has named it. */
    sessionId(id) {
      try {
        return sessionOf(id, JSON.parse(fs.readFileSync(meta(id), 'utf8')));
      } catch {
        return undefined;
      }
    },
    update(id, fields) {
      try {
        write(id, { ...JSON.parse(fs.readFileSync(meta(id), 'utf8')), ...fields });
      } catch {}
    },
    list() {
      let names = [];
      try {
        names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
      } catch {}
      const all = names.flatMap((n) => {
        const id = n.slice(0, -5);
        try {
          const record = JSON.parse(fs.readFileSync(meta(id), 'utf8'));
          return [{ ...record, run: id, sessionId: sessionOf(id, record), log: log(id) }];
        } catch {
          return [];
        }
      }).sort((a, b) => b.at - a.at);
      for (const old of all.slice(KEEP)) for (const f of [meta(old.run), log(old.run)]) fs.rmSync(f, { force: true });
      return all.slice(0, KEEP);
    },
  };
}
