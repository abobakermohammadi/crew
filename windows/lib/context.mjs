// How full an agent's context window is, when its transcript says. The window size is only given
// when the tool reports it (Codex does, Claude does not), never guessed.
import { createCache, stat, tail } from './files.mjs';

const TAIL = 64 * 1024;
const DEEP = 512 * 1024;
const num = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

export function contextFrom(records) {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    const u = r.type === 'assistant' && !r.isSidechain && r.message?.model !== '<synthetic>' && r.message?.usage;
    if (u) {
      const used = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
      if (used) return { used };
    }
    const info = r.payload?.type === 'token_count' && r.payload.info;
    if (info) {
      const used = num(info.last_token_usage?.input_tokens);
      const max = num(info.model_context_window);
      if (used) return { used, ...(max ? { max } : {}) };
    }
  }
  return null;
}

export function createContext() {
  const cache = createCache(200);
  return (file) => {
    const st = file && stat(file);
    if (!st) return null;
    return cache(file, st, () => {
      const near = tail(file, st.size, TAIL);
      // Sub-agent records are marked "sidechain" in their own files, where they are the whole story.
      const found = contextFrom(near);
      return found ?? (st.size > TAIL ? contextFrom(tail(file, st.size, DEEP)) : null);
    });
  };
}
