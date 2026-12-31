// The conversation and journal live with us, so switching accounts loses nothing.
// Roles: owner (their own words), chief, data (anything from outside), line (a journal line).
import fs from 'node:fs';
import path from 'node:path';
import { appendLine, cut, newId, normal, oneLine, readLines, writeFile } from '../util.mjs';
import { mask, privateText } from '../safety.mjs';

const KEEP = 400;

export function createConversation({ dataDir, now = Date.now }) {
  const file = path.join(dataDir, 'conversation.jsonl');
  if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
  let rows = null, rev = 0;
  const listeners = new Set();
  function all() {
    if (rows) return rows;
    rows = readLines(file);
    if (rows.length > KEEP * 2) {
      rows = rows.slice(-KEEP);
      writeFile(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    }
    return rows;
  }
  const touch = () => {
    rev++;
    for (const wake of [...listeners]) wake();
  };
  return {
    erase(body) {
      const key = normal(body).replace(/\s+/g, ' ');
      if (!key) return;
      rows = all().filter(r => !normal(r.text).replace(/\s+/g, ' ').includes(key));
      writeFile(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      touch();
    },
    add(role, text, extra = {}) {
      const row = { id: newId('m'), at: now(), role, text: privateText(text) && role === 'owner' ? '[hidden]' : mask(text), ...extra };
      all().push(row);
      if (rows.length > KEEP * 2) rows.splice(0, rows.length - KEEP);
      appendLine(file, row);
      touch();
      return row;
    },
    all,
    touch,
    rev: () => `${rev}-${all().at(-1)?.id || 0}`,
    onChange(wake) {
      listeners.add(wake);
      return () => listeners.delete(wake);
    },
    /** The last few turns, oldest first. */
    recent: (n) => all().filter((r) => r.role !== 'line' && !r.proposal).slice(-n),
    /**
     * Everything before the last few turns, boiled down by plain code (no AI, no tokens): what the owner said and
     * the first sentence of each answer. Outside text is only named, never carried over.
     */
    summary(skip, maxChars = 2400) {
      const older = all().filter((r) => r.role !== 'line' && !r.proposal).slice(0, -skip || undefined).slice(-60);
      const lines = older.map((r) =>
        r.role === 'owner' ? `- owner: ${cut(oneLine(r.text), 140)}`
          : r.role === 'data' ? `- (something from ${r.source || 'outside'} was shared)`
            : `- you: ${cut(oneLine(r.text).split(/(?<=[.!?]) /)[0], 100)}`);
      let size = 0, from = lines.length;
      while (from > 0 && size + lines[from - 1].length < maxChars) size += lines[--from].length + 1;
      return lines.slice(from).join('\n');
    },
  };
}
