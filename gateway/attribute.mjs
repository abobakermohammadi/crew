// A lead and its sub-agents share one MCP server, so the call alone cannot say who made it. Their
// transcripts can: the same tool call, with the same words, seconds apart. Exactly one match, or the lead.
import { stat, tail } from './files.mjs';

const WINDOW = 20_000;
const TAIL = 512 * 1024;
const FIELDS = { share: ['title', 'text', 'image_path', 'url'], ask_for_hands: ['reason', 'app', 'url'] };
const words = (tool, input) => JSON.stringify(FIELDS[tool].map((k) => (typeof input?.[k] === 'string' ? input[k].trim() : '')));

/** How many times this transcript made that call around that moment. */
export function calls(file, size, tool, input, at) {
  const wanted = words(tool, input);
  const named = new RegExp(`(^|__)${tool}$`);
  const first = String(input?.[FIELDS[tool][0]] ?? '').trim();
  let n = 0;
  for (const r of tail(file, size, TAIL)) {
    if (Math.abs((Date.parse(r.timestamp) || 0) - at) > WINDOW) continue;
    if (r.type === 'assistant' && Array.isArray(r.message?.content)) {
      for (const p of r.message.content) if (p?.type === 'tool_use' && named.test(p.name) && words(tool, p.input) === wanted) n++;
    } else if (r.type === 'response_item' && /_call$/.test(r.payload?.type || '')) {
      const { name = '', arguments: args, input: script } = r.payload;
      let parsed = null;
      try {
        parsed = JSON.parse(args);
      } catch {}
      if (named.test(name) && parsed && words(tool, parsed) === wanted) n++;
      else if (first && typeof script === 'string' && script.includes(`${tool}(`) && script.includes(first)) n++;
    }
  }
  return n;
}

export function createAttributor({ state, delays = [0, 2000, 10_000] }) {
  const timers = new Set();

  function search(tool, input, at, leadId) {
    const all = state.sources();
    const team = leadId ? all.filter((s) => s.leadId === leadId) : all;
    const hits = [];
    let total = 0;
    for (const source of team) {
      const st = stat(source.file);
      if (!st || st.mtimeMs < at - WINDOW) continue;
      const n = calls(source.file, st.size, tool, input, at);
      total += n;
      if (n) hits.push(source);
    }
    return { total, hit: hits[0] };
  }

  return {
    /** Calls apply(source) once, if the call turns out to be one sub-agent's. */
    find(tool, input, caller, apply, at = Date.now()) {
      const attempt = async (i) => {
        await state.findWorkers();
        const { total, hit } = search(tool, input, at, caller.leadId);
        // One match settles it, even if it is the lead's own. None yet: the line may not be written.
        if (total === 1 && hit.worker) return apply(hit);
        if (total === 0 && i + 1 < delays.length) later(i + 1);
      };
      const later = (i) => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          attempt(i).catch(() => {});
        }, delays[i]);
        timer.unref();
        timers.add(timer);
      };
      later(0);
    },
    close: () => timers.forEach(clearTimeout),
  };
}
