// Turns Claude Code and Codex .jsonl records into terminal rows. Fed record by record, so a growing
// file is only read where it grew, and a row keeps its id while it goes from running to ok.
import fs from 'node:fs';
import path from 'node:path';
import { identify, MAX_IMAGE } from './images.mjs';

const FIRST_READ = 2 * 1024 * 1024;
const KEEP = 200;
const RAW = 8000; // per field, before the display caps

const raw = (s) => (typeof s === 'string' ? (s.length > 4 * RAW ? s.slice(0, 4 * RAW) : s) : '');
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text || '')).filter(Boolean).join('\n') : '');
const time = (r) => Date.parse(r.timestamp) || 0;
// When the source says so; a row never gets a made-up time.
const stamp = (at) => (at > 0 ? { at } : {});
const diffOf = (before, after) => [
  ...(before ? raw(before).split('\n').map((text) => ({ sign: '-', text })) : []),
  ...(after ? raw(after).split('\n').map((text) => ({ sign: '+', text })) : []),
].slice(0, 60);
const unified = (text) => raw(text).split('\n')
  .filter((l) => /^[ +-]/.test(l) && !/^(\+\+\+|---) /.test(l))
  .map((l) => ({ sign: l[0], text: l.slice(1) })).slice(0, 60);

const PICTURE = /\.(png|jpe?g|gif|webp)$/i;
const PEEK = 256 * 1024; // of base64: enough for the header, which says what it is and how big

/** The pictures a record carries as base64: [{call, data}], always in the same order. */
export function picturesIn(r) {
  const out = [];
  const add = (call, data) => typeof data === 'string' && data && out.push({ call, data });
  if (['user', 'assistant'].includes(r.type) && Array.isArray(r.message?.content)) {
    for (const p of r.message.content) {
      if (p?.type === 'image') add(null, p.source?.data);
      if (p?.type !== 'tool_result') continue;
      const before = out.length;
      for (const c of Array.isArray(p.content) ? p.content : []) if (c?.type === 'image') add(p.tool_use_id, c.source?.data);
      if (out.length === before) add(p.tool_use_id, r.toolUseResult?.file?.base64);
    }
  } else if (r.type === 'response_item' && r.payload?.type === 'image_generation_call') {
    add(null, r.payload.result);
  } else if (r.type === 'response_item' && r.payload?.type === 'message' && Array.isArray(r.payload.content)) {
    for (const c of r.payload.content) if (['input_image', 'output_image'].includes(c?.type))
      add(null, /^data:image\/[a-z+]+;base64,(.*)$/s.exec(c.image_url)?.[1]);
  } else if (r.type === 'response_item' && Array.isArray(r.payload?.output)) {
    for (const c of r.payload.output) if (c?.type === 'input_image') add(r.payload.call_id, /^data:image\/[a-z+]+;base64,(.*)$/s.exec(c.image_url)?.[1]);
  }
  return out;
}

// Only where the picture is in the file is remembered, never the picture itself.
function refs(s, r, call) {
  if (!s.line) return [];
  return picturesIn(r).flatMap((x, i) => {
    if (x.call !== call || (x.data.length * 3) / 4 > MAX_IMAGE) return [];
    const info = identify(Buffer.from(x.data.slice(0, PEEK), 'base64'));
    return info ? [{ ...s.line, i, ext: info.ext, w: info.w, h: info.h }] : [];
  });
}
/** Picture files a step names itself, shown when the transcript does not carry the picture. */
const named = (s, list) => list.filter((f) => typeof f === 'string' && PICTURE.test(f)).map((f) => path.resolve(s.cwd || '/', f)).slice(0, 8);

const CLAUDE_NAMES = { Edit: 'Update', MultiEdit: 'Update', NotebookEdit: 'Update', Grep: 'Search', Glob: 'Search', Agent: 'Task', WebFetch: 'Fetch', WebSearch: 'Web Search' };

function claudeArg(name, input, rel) {
  const i = input || {};
  if (name === 'Bash') return String(i.command || '');
  if (i.file_path || i.notebook_path) return rel(i.file_path || i.notebook_path);
  return String(i.pattern ?? i.url ?? i.query ?? i.description ?? Object.values(i).find((v) => typeof v === 'string') ?? '');
}

function newState() {
  const rows = [];
  const byId = new Map();
  return {
    rows,
    byId,
    add(row) {
      const old = byId.get(row.id);
      if (old) return Object.assign(old, row);
      rows.push(row);
      byId.set(row.id, row);
      if (rows.length > KEEP) byId.delete(rows.shift().id);
      return row;
    },
    open: null, // is a turn running? null = not known from what was read
    turn: '',
    startedAt: 0,
    model: '',
    cwd: '',
    queued: 0,
    usage: new Map(), // message id -> output tokens in this turn
    todos: new Map(), // the agent's own to-do list: id -> {id, text, state}
    todosAt: 0,
    creating: new Map(), // tool use id -> task text, until its number comes back
  };
}

const rel = (s) => (file) => {
  const f = String(file);
  return s.cwd && f.startsWith(`${s.cwd}/`) ? f.slice(s.cwd.length + 1) : f;
};

function begin(s, id, at) {
  s.open = true;
  s.turn = id;
  s.startedAt = at;
  s.usage.clear();
}

const TODO_STATE = { pending: 'todo', in_progress: 'doing', completed: 'done' };

/** A whole new list: Claude's TodoWrite, Codex's update_plan. */
function setList(s, list, textOf, at) {
  if (!Array.isArray(list)) return;
  s.todos = new Map(list.slice(0, 100).map((x, i) => {
    const id = String(x?.id ?? i + 1);
    return [id, { id, text: String(textOf(x) ?? ''), state: TODO_STATE[x?.status] || 'todo' }];
  }));
  s.todosAt = at;
}

/** Claude's TaskCreate and TaskUpdate change the list one item at a time. */
function claudeTask(s, p, at) {
  if (p.name === 'TodoWrite') return setList(s, p.input?.todos, (x) => x?.content, at);
  if (p.name === 'TaskCreate') return void s.creating.set(p.id, String(p.input?.subject || p.input?.description || ''));
  if (p.name !== 'TaskUpdate') return;
  const id = String(p.input?.taskId ?? '');
  if (p.input?.status === 'deleted') s.todos.delete(id);
  else if (id) {
    const had = s.todos.get(id) || { id, text: '', state: 'todo' };
    s.todos.set(id, { id, text: p.input?.subject ? String(p.input.subject) : had.text, state: TODO_STATE[p.input?.status] || had.state });
  }
  s.todosAt = at;
}

export function feedClaude(s, r) {
  if (r.cwd) s.cwd = r.cwd;
  if (r.type === 'queue-operation') {
    s.queued = r.operation === 'enqueue' ? s.queued + 1 : Math.max(0, s.queued - 1);
    return;
  }
  const at = time(r);
  const said = (id, text) => {
    // Claude Code writes a slash command in tags: shown the way it was typed. (/context is Crew's own asking.)
    const command = /<command-name>\/?([\w:-]+)<\/command-name>/.exec(String(text || ''));
    const args = command ? /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim() ?? '' : '';
    const t = command ? (command[1] === 'context' && !args ? '' : `/${command[1]}${args ? ` ${args}` : ''}`) : String(text || '').trim();
    const pictures = refs(s, r, null);
    if ((!t || t.startsWith('<')) && !pictures.length) return false;
    s.add({ id, role: 'you', text: raw(t), ...(pictures.length ? { pictures } : {}), ...stamp(at) });
    return true;
  };
  if (r.type === 'attachment' && r.attachment?.type === 'queued_command' && typeof r.attachment.prompt === 'string') {
    said(r.uuid, r.attachment.prompt);
  } else if (r.type === 'user') {
    const c = r.message?.content;
    if (Array.isArray(c)) {
      for (const p of c) {
        if (p?.type !== 'tool_result') continue;
        s.open = true;
        if (s.creating.has(p.tool_use_id)) {
          const number = r.toolUseResult?.task?.id ?? /Task #(\d+)/.exec(textOf(p.content))?.[1];
          if (!p.is_error && number !== undefined) s.todos.set(String(number), { id: String(number), text: s.creating.get(p.tool_use_id), state: 'todo' }), (s.todosAt = at);
          s.creating.delete(p.tool_use_id);
        }
        const row = s.byId.get(p.tool_use_id);
        if (!row) continue;
        const result = r.toolUseResult;
        row.status = p.is_error ? 'error' : 'ok';
        row.output = raw(!p.is_error && typeof result?.stdout === 'string' ? [result.stdout, result.stderr].filter(Boolean).join('\n') : textOf(p.content));
        if (row.name === 'Update' || row.name === 'Write') {
          row.output = p.is_error ? row.output : '';
          if (p.is_error) delete row.diff;
          else if (result?.structuredPatch?.length) row.diff = unified(result.structuredPatch.flatMap((h) => h.lines || []).join('\n'));
        }
        if (row.name === 'Read' && !p.is_error) row.output = `Read ${result?.file?.numLines ?? row.output.split('\n').length} lines`;
        const shots = Array.isArray(p.content) || result?.file?.base64 ? refs(s, r, p.tool_use_id) : [];
        if (shots.length) row.pictures = shots;
        if (shots.length && row.name === 'Read') row.output = '';
      }
    }
    if (r.isMeta) return;
    const text = typeof c === 'string' ? c : (c || []).filter((p) => p?.type === 'text').map((p) => p.text).join('\n');
    if (text.startsWith('[Request interrupted')) s.open = false;
    else if (said(r.uuid, text)) begin(s, r.uuid, at);
  } else if (r.type === 'assistant') {
    const m = r.message || {};
    if (m.model && m.model !== '<synthetic>') s.model = m.model;
    if (m.usage?.output_tokens) s.usage.set(m.id || r.uuid, m.usage.output_tokens);
    const parts = Array.isArray(m.content) ? m.content : [];
    const pictures = refs(s, r, null);
    if (pictures.length) s.add({ id: `${r.uuid}:images`, role: 'agent', text: '', pictures, ...stamp(at) });
    parts.forEach((p, i) => {
      if (p?.type === 'text' && p.text?.trim()) s.add({ id: `${r.uuid}:${i}`, role: 'agent', text: raw(p.text.trim()), ...stamp(at) });
      if (p?.type !== 'tool_use') return;
      claudeTask(s, p, at);
      const name = CLAUDE_NAMES[p.name] || String(p.name || 'tool').replace(/^mcp__[0-9a-f-]{36}__/, '').replace(/^mcp__(.+?)__/, '$1 ');
      const row = { id: p.id, role: 'tool', name, text: raw(claudeArg(p.name, p.input, rel(s))), status: 'running', ...stamp(at) };
      if (p.name === 'Edit') row.diff = diffOf(p.input?.old_string, p.input?.new_string);
      else if (p.name === 'MultiEdit') row.diff = (p.input?.edits || []).flatMap((e) => diffOf(e.old_string, e.new_string)).slice(0, 60);
      else if (p.name === 'Write') row.diff = diffOf('', p.input?.content);
      const files = named(s, p.name === 'SendUserFile' ? [p.input?.files].flat() : p.name === 'Read' || p.name === 'Write' ? [p.input?.file_path] : []);
      if (files.length) row.paths = files;
      s.add(row);
    });
    const busy = parts.some((p) => p?.type === 'tool_use') || m.stop_reason === 'tool_use';
    s.open = r.isApiErrorMessage ? false : busy || !m.stop_reason;
  }
}

// Codex runs tools through a small script; the command inside it is what a person wants to see.
function codexArg(input) {
  let a = input;
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a);
    } catch {
      const m = /cmd["']?\s*:\s*(["'`])((?:\\.|(?!\1)[\s\S])*)\1/.exec(a);
      if (m) return m[2].replace(/\\n/g, '\n').replace(/\\(["'`\\])/g, '$1');
      return a.split('\n').find((l) => l.trim() && !l.trim().startsWith('//'))?.trim() || '';
    }
  }
  const c = a?.cmd ?? a?.command;
  return Array.isArray(c) ? shellLine(c) : String(c ?? '');
}
const shellLine = (argv) => (/sh$/.test(argv[0] || '') && /^-l?c$/.test(argv[1] || '') ? String(argv[2] ?? '') : argv.join(' '));

const patchRow = (id, patch, s) => {
  const files = [...String(patch).matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((m) => rel(s)(m[1]));
  return { id, role: 'tool', name: 'Update', text: files.join(', '), status: 'running', diff: unified(String(patch).replace(/\\n/g, '\n')) };
};

// update_plan arrives as a tool call of its own, or inside the little script Codex runs.
function codexPlan(s, p, at) {
  const input = String(p.arguments ?? p.input ?? '');
  if (p.name === 'update_plan') {
    try {
      setList(s, JSON.parse(input).plan, (x) => x?.step, at);
    } catch {}
  } else if (input.includes('update_plan(')) {
    const found = [...input.matchAll(/step["']?\s*:\s*(["'`])((?:\\.|(?!\1)[\s\S])*)\1\s*,\s*["']?status["']?\s*:\s*["'](\w+)["']/g)];
    if (found.length) setList(s, found.map((m) => ({ step: m[2], status: m[3] })), (x) => x.step, at);
  }
}

export function feedCodex(s, r) {
  const p = r.payload || {};
  const at = time(r);
  s.calls ??= new Map(); // call id -> {row, items}
  if (r.type === 'session_meta') s.cwd = p.cwd || s.cwd;
  else if (r.type === 'turn_context') s.model = p.model || s.model;
  else if (r.type === 'event_msg') {
    if (p.type === 'task_started') begin(s, p.turn_id || String(at), at);
    else if (p.type === 'task_complete' || p.type === 'turn_aborted') s.open = false;
    else if (p.type === 'token_count' && p.info?.last_token_usage) s.usage.set(r.timestamp, p.info.last_token_usage.output_tokens || 0);
    else if (p.type === 'item_completed') codexItem(s, p.item || {}, at);
  } else if (r.type === 'response_item') {
    if (p.type === 'image_generation_call') {
      const pictures = refs(s, r, null);
      if (pictures.length) s.add({ id: p.id || `picture-${s.line.at}`, role: 'agent', text: '', pictures, ...stamp(at) });
    } else if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const text = textOf(p.content).trim();
      const pictures = refs(s, r, null);
      if ((!text || (p.role === 'user' && /^[<#]/.test(text))) && !pictures.length) return;
      s.add({ id: p.id || `m${at}:${text.length}`, ...(pictures.length ? { pictures } : {}), role: p.role === 'user' ? 'you' : 'agent', text: raw(text), ...stamp(at) });
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      codexPlan(s, p, at);
      if (p.name === 'update_plan') return;
      if (p.name === 'wait' || p.name === 'wait_agent') return; // polling, not work
      const input = p.type === 'function_call' ? p.arguments : p.input;
      const patch = /\*\*\* Begin Patch[\s\S]*?(?:\*\*\* End Patch|$)/.exec(String(input));
      const id = p.call_id || p.id;
      const shell = /exec|shell/.test(p.name || '');
      const row = patch ? patchRow(id, patch[0], s)
        : { id, role: 'tool', name: shell ? 'Bash' : String(p.name || 'tool'), text: raw(shell ? codexArg(input) : String(input ?? '')), status: 'running' };
      s.calls.set(id, { row: s.add({ ...row, ...stamp(at) }), items: 0 });
      s.open ??= true;
    } else if (/_output$/.test(p.type || '')) {
      const call = s.calls.get(p.call_id);
      if (!call) return;
      s.calls.delete(p.call_id);
      const { row, items } = call;
      const shots = Array.isArray(p.output) ? refs(s, r, p.call_id) : [];
      if (shots.length) row.pictures = shots;
      if (items) return; // the items inside it already told the whole story
      let out = p.output;
      let failed = false;
      if (typeof out === 'string') {
        try {
          const j = JSON.parse(out);
          if (typeof j?.output === 'string') (failed = !!j.metadata?.exit_code), (out = j.output);
        } catch {}
      }
      out = textOf(out);
      failed ||= /^(Script failed|aborted|apply_patch verification failed)/i.test(out);
      row.status = failed ? 'error' : 'ok';
      row.output = row.name === 'Update' && !failed ? '' : raw(out);
    }
  }
}

// Finished commands and patches. They belong to the call that is open, so its row is updated in place.
function codexItem(s, item, at) {
  const call = s.calls && [...s.calls.values()].pop();
  const place = (row) => {
    if (!call) return s.add({ ...row, ...stamp(at) });
    const n = call.items++;
    if (n) return s.add({ ...row, ...stamp(at), id: `${call.row.id}:${n}` });
    delete call.row.diff;
    return Object.assign(call.row, row, { id: call.row.id });
  };
  if (item.type === 'CommandExecution') {
    place({
      id: item.id, role: 'tool', name: 'Bash',
      text: raw(shellLine(Array.isArray(item.command) ? item.command : [String(item.command || '')])),
      status: item.exit_code || item.status === 'failed' ? 'error' : 'ok',
      output: raw(item.aggregated_output || ''),
    });
  } else if (item.type === 'FileChange') {
    const changes = Object.entries(item.changes || {});
    const files = named(s, changes.filter(([, c]) => !c.unified_diff && c.type !== 'delete').map(([file]) => file));
    place({
      ...(files.length ? { paths: files } : {}),
      id: item.id, role: 'tool', name: 'Update',
      text: changes.map(([file]) => rel(s)(file)).join(', '),
      status: item.status === 'failed' ? 'error' : 'ok',
      output: item.status === 'failed' ? raw(item.stderr || '') : '',
      diff: changes.flatMap(([, c]) => (c.unified_diff ? unified(c.unified_diff) : diffOf('', c.content))).slice(0, 60),
    });
  }
}

/** Follows transcript files: parses what is new since the last look. */
export function createFollower(max = 6) {
  const files = new Map(); // path -> {offset, state, rest, feed}

  function open(file, size) {
    const f = { offset: Math.max(0, size - FIRST_READ), state: newState(), rest: Buffer.alloc(0), feed: null, skip: size > FIRST_READ };
    files.delete(file);
    files.set(file, f);
    if (files.size > max) files.delete(files.keys().next().value);
    return f;
  }

  return function follow(file) {
    const st = fs.statSync(file);
    let f = files.get(file);
    if (!f || st.size < f.offset) f = open(file, st.size);
    else files.delete(file), files.set(file, f);
    if (st.size > f.offset) {
      const fd = fs.openSync(file, 'r');
      let chunk;
      try {
        // A screenshot can span the entire initial tail. Recover just that boundary record.
        if (f.skip) {
          const block = Buffer.alloc(65536);
          const floor = Math.max(0, f.offset - 32 * 1024 * 1024);
          while (f.offset > floor) {
            const start = Math.max(floor, f.offset - block.length);
            const n = fs.readSync(fd, block, 0, f.offset - start, start);
            const newline = block.lastIndexOf(10, n - 1);
            f.offset = newline < 0 ? start : start + newline + 1;
            if (newline >= 0 || !start) { f.skip = false; break; }
          }
        }
        chunk = Buffer.alloc(st.size - f.offset);
        chunk = chunk.subarray(0, fs.readSync(fd, chunk, 0, chunk.length, f.offset));
      } finally {
        fs.closeSync(fd);
      }
      f.offset += chunk.length;
      const data = Buffer.concat([f.rest, chunk]);
      const base = f.offset - data.length; // where data begins in the file
      const end = data.lastIndexOf(10);
      f.rest = Buffer.from(data.subarray(end + 1)); // a half-written line waits
      for (let from = 0, to; from <= end; from = to + 1) {
        to = data.indexOf(10, from);
        if (f.skip) { f.skip = false; continue; }
        let r;
        try {
          r = JSON.parse(data.toString('utf8', from, to));
        } catch {
          continue;
        }
        f.state.line = { at: base + from, len: to - from };
        f.feed ??= /^(session_meta|response_item|event_msg|turn_context|world_state|token_usage_record|compacted|inter_agent_communication_metadata)$/.test(r.type) ? feedCodex : feedClaude;
        f.feed(f.state, r);
      }
    }
    return { state: f.state, mtime: st.mtimeMs };
  };
}

