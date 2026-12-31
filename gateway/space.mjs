// What fills a chat's context, from its own transcript. The total is what the last answer reported; how it
// splits is an estimate from the text lengths in the file. Read once, then only where the file grew.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { accountEnv, finder } from './ways.mjs';

const CHARS = 4; // per token
const PICTURE = 1600; // tokens: a full screenshot is about this much
const CHUNK = 1 << 20;
const LINE = 64 * CHUNK; // a longer line is skipped
const FILES = 20;
const DAY = 24 * 3600_000;
const WANTED = /"type":\s*"(user|assistant)"|compact_boundary|queued_command/;
const REMINDER = /<system-reminder[^>]*>[\s\S]*?<\/system-reminder[^>]*>/g;
const num = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

const zero = () => ({ files: 0, answers: 0, yours: 0 });
const fresh = () => ({ said: zero(), waiting: zero(), injected: 0, setup: null, total: 0 });

/** Text length of a content block, in tokens; pictures are a fixed guess and never their base64. */
function measure(state, content) {
  let tokens = 0;
  for (const c of typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []) {
    if (c?.type === 'image') tokens += PICTURE;
    else if (c?.type === 'text') {
      const own = String(c.text ?? '').replace(REMINDER, '');
      state.injected += (String(c.text ?? '').length - own.length) / CHARS;
      tokens += own.length / CHARS;
    }
  }
  return tokens;
}

/** One record of a Claude transcript. */
export function feed(state, r) {
  if (r.isSidechain) return; // a helper's own context
  if (r.type === 'system' && r.subtype === 'compact_boundary') {
    Object.assign(state, fresh(), { total: num(r.compactMetadata?.postTokens), compacted: true });
  } else if (r.type === 'attachment' && r.attachment?.type === 'queued_command') {
    state.waiting.yours += measure(state, r.attachment.prompt);
  } else if (r.type === 'user') {
    const content = r.message?.content;
    if (r.isCompactSummary) state.waiting.answers += measure(state, content);
    else if (r.isMeta || (typeof content === 'string' && /^<(command-|local-command|system-reminder|task-notification)/.test(content))) {
      state.injected += measure(state, content);
    } else {
      for (const c of typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []) {
        if (c?.type === 'tool_result') state.waiting.files += measure(state, c.content);
        else state.waiting.yours += measure(state, [c]);
      }
    }
  } else if (r.type === 'assistant' && r.message?.model !== '<synthetic>') {
    const u = r.message?.usage || {};
    const sent = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
    if (sent) {
      // What was waiting has now been sent, so the total covers it.
      if (!state.setup) {
        const w = state.waiting;
        state.setup = { sent, before: w.files + w.answers + w.yours, injected: state.injected };
      }
      for (const k of Object.keys(state.said)) state.said[k] += state.waiting[k];
      state.waiting = zero();
      state.total = sent + num(u.output_tokens);
      state.model = r.message.model;
    }
    // Thinking is left out: the file does not say whether it stays.
    for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
      if (c?.type === 'text') state.said.answers += String(c.text ?? '').length / CHARS;
      else if (c?.type === 'tool_use') state.said.files += JSON.stringify(c.input ?? {}).length / CHARS;
    }
  }
}

/** The parts, adding up to the total exactly; none when the numbers do not fit together. */
export function split(state) {
  const { total, setup, said } = state;
  if (!total || !setup) return [];
  // Reminders that came in later are part of the setup too.
  const base = Math.round(setup.sent - setup.before + (state.injected - setup.injected));
  const rest = total - base;
  const whole = said.files + said.answers + said.yours;
  if (base <= 0 || rest < 0 || (rest > 0 && !whole)) return [];
  const files = whole ? Math.floor((rest * said.files) / whole) : 0;
  const yours = whole ? Math.floor((rest * said.yours) / whole) : 0;
  return [
    { name: 'Setup', tokens: base },
    { name: 'Files and commands', tokens: files },
    { name: 'Answers', tokens: rest - files - yours },
    { name: 'Your messages', tokens: yours },
  ].filter((p) => p.tokens > 0);
}

export function createSpace({ home, dir, env, contextOf, command, bins, timeout = 20_000, now = Date.now }) {
  const files = new Map(); // path -> {offset, state}
  const which = finder({ home, env, bins });
  const windowsFile = path.join(dir, 'windows.json');
  // How far each chat was counted, so a restart does not read a chat of 200 MB again. Numbers only, no words.
  const countedFile = path.join(dir, 'counted.json');
  try {
    const kept = JSON.parse(fs.readFileSync(countedFile, 'utf8'));
    if (kept.v === 1) for (const [file, f] of kept.files.slice(-FILES)) if (f.offset > 0 && f.state && typeof f.state === 'object') files.set(file, f);
  } catch {}
  function keep() {
    const tmp = `${countedFile}.${process.pid}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, files: [...files] }), { mode: 0o600 });
      fs.renameSync(tmp, countedFile);
    } catch {}
  }
  let off = false; // a window question once cost something: never again
  let queue = Promise.resolve(); // one at a time
  let asking = Promise.resolve();

  async function read(file) {
    const { size, ino } = fs.statSync(file);
    let f = files.get(file);
    if (!f || size < f.offset || f.ino !== ino) f = { offset: 0, ino, state: fresh() };
    files.delete(file);
    files.set(file, f);
    if (files.size > FILES) files.delete(files.keys().next().value);
    if (size === f.offset) return f.state;
    const handle = await fs.promises.open(file, 'r');
    try {
      const chunk = Buffer.allocUnsafe(CHUNK);
      let parts = [], held = 0, at = f.offset, skip = false;
      while (at < size) {
        const { bytesRead } = await handle.read(chunk, 0, Math.min(CHUNK, size - at), at);
        if (!bytesRead) break;
        const data = chunk.subarray(0, bytesRead);
        let from = 0;
        for (let end; (end = data.indexOf(10, from)) >= 0; from = end + 1) {
          if (!skip) {
            const line = (parts.length ? Buffer.concat([...parts, data.subarray(from, end)]) : data.subarray(from, end)).toString('utf8');
            if (WANTED.test(line)) {
              try {
                feed(f.state, JSON.parse(line));
              } catch {}
            }
          }
          parts = [];
          held = 0;
          skip = false;
          f.offset = at + end + 1; // a half-written line is read again next time
        }
        if (from < data.length && !skip) {
          parts.push(Buffer.from(data.subarray(from)));
          held += data.length - from;
          if (held > LINE) (skip = true), (parts = []);
        }
        at += bytesRead;
        if (skip) f.offset = at;
      }
    } finally {
      await handle.close();
    }
    keep();
    return f.state;
  }

  /** The model's window as `claude -p /context` says it: no chat, no turn, no cost. Once a model and day. */
  async function windowOf(model, file) {
    if (!/^claude-[a-z0-9.-]+(\[1m\])?$/.test(model || '')) return undefined;
    const account = accountEnv(dir, 'claude', file);
    const key = `${model}\n${account?.CLAUDE_CONFIG_DIR || ''}`;
    let all = {};
    try {
      all = JSON.parse(fs.readFileSync(windowsFile, 'utf8'));
    } catch {}
    if (all[key] && now() - all[key].at < DAY) return all[key].max || undefined;
    const cli = command ?? (env.CREW_METERS === 'off' ? null : which('claude'));
    if (!cli || off) return undefined;
    const max = await new Promise((resolve) => {
      const child = execFile(cli, ['-p', '/context', '--output-format', 'json', '--no-session-persistence', '--model', model],
        { cwd: dir, env: { ...env, ...account }, timeout, maxBuffer: 4 << 20 }, (error, out) => {
          try {
            const all = JSON.parse(out);
            const r = Array.isArray(all) ? all.findLast((x) => x.type === 'result') : all;
            if (r.num_turns !== 0 || r.total_cost_usd !== 0) {
              off = true;
              console.error('crew: asking claude for a window size was not free, so it stays off');
              return resolve(0);
            }
            const m = /\*\*Tokens:\*\*[^\n/]*\/\s*([\d.]+)\s*([km])\b/i.exec(r.result);
            resolve(m ? Math.round(Number(m[1]) * (m[2].toLowerCase() === 'm' ? 1e6 : 1e3)) : 0);
          } catch {
            resolve(0);
          }
        });
      child.stdin?.end();
    });
    all[key] = { at: now(), max };
    try {
      fs.writeFileSync(windowsFile, JSON.stringify(all), { mode: 0o600 });
    } catch {}
    return max || undefined;
  }

  async function look(info, file) {
    const out = (total, max, parts) => ({ total, ...(max && total <= max ? { max } : {}), parts, estimated: parts.length > 0, at: now() });
    if (/codex/i.test(info.tool || '')) {
      // Its token records hold totals only, so there are no parts.
      const c = contextOf(file);
      if (c) return out(c.used, c.max, []);
    } else {
      const state = await read(file);
      if (state.total) {
        const max = await (asking = asking.then(() => windowOf(state.model, file)).catch(() => undefined));
        return out(state.total, max, split(state));
      }
    }
    throw new Failure(404, 'That chat does not say how full it is.');
  }

  return {
    space(info, file) {
      const run = () => look(info, file);
      return (queue = queue.then(run, run));
    },
  };
}
