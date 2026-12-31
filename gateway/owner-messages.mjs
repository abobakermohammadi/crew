// Private adapter for Alfred. Display rows lose timestamps and can mix tool output
// and queued prompts into a "you" row. Read only direct, single-part user events.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const hash = text => crypto.createHash('sha256').update(text.trim()).digest('base64url');
function typed(r) {
  const p = r.payload || r.message;
  if (!p || [r, p].some(x => x.isMeta || x.isSidechain || x.isCompactSummary || x.agentId ||
    x.forwarded || x.isForwarded || x.voice || x.toolUseResult || x.parentToolUseID || x.source || x.origin || x.synthetic)) return;
  if (r.type === 'event_msg' && p.type === 'user_message' && !p.images?.length && !p.local_images?.length) return p.message;
  if (r.type !== 'user' || p.role !== 'user') return;
  if (typeof p.content === 'string') return p.content;
  if (Array.isArray(p.content) && p.content.length === 1 && p.content[0]?.type === 'text') return p.content[0].text;
}

export function createOwnerMessages({ home, dir, state, accountRoots = () => [] }) {
  const roots = ['.claude/projects', '.codex/sessions'].map(rel => path.join(home, rel) + path.sep);
  // A draft or forward delivered by Crew will look like user input in a CLI log.
  // Remember only fingerprints, including across restarts.
  const excluded = path.join(dir, 'non-owner.sha256');
  function exclude(text) {
    fs.appendFileSync(excluded, hash(text) + '\n', { mode: 0o600 });
  }
  async function read(since) {
    await state.current();
    const canonicalHome = fs.realpathSync(home);
    const skip = new Set(fs.existsSync(excluded) ? fs.readFileSync(excluded, 'utf8').split('\n') : []);
    const found = [];
    // Bound both I/O and working set, even for multi-GB logs. Never open remote files.
    const leads = state.sessions().filter(s => s.file && s.at >= since && /^(Claude Code|Codex)$/.test(s.tool))
      .sort((a, b) => b.at - a.at).slice(0, 32);
    for (const lead of leads) {
      const all = [...roots, ...['claude', 'codex'].flatMap(accountRoots).map(root => root + path.sep)];
      if (!lead.file.endsWith('.jsonl') || !all.some(root => path.resolve(lead.file).startsWith(root))) continue;
      let fd;
      try {
        if (fs.realpathSync(lead.file) !== path.join(canonicalHome, path.relative(home, lead.file))) continue;
        fd = fs.openSync(lead.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) continue;
        const start = Math.max(0, stat.size - 512 * 1024);
        const bytes = Buffer.alloc(stat.size - start);
        const n = fs.readSync(fd, bytes, 0, bytes.length, start);
        const lines = bytes.toString('utf8', 0, n).split('\n');
        const messages = [];
        for (let i = lines.length - 1; i >= (start ? 1 : 0) && messages.length < 50; i--) {
          if (!lines[i] || lines[i].length > 8192) continue;
          let r;
          try { r = JSON.parse(lines[i]); } catch { continue; }
          if (!r) continue;
          const at = Date.parse(r.timestamp);
          if (!at || at < since) continue;
          const text = typed(r);
          if (typeof text !== 'string' || text.length > 300 || skip.has(hash(text))) continue;
          messages.push({ role: 'owner', typed: true, chat: lead.agentId, at, text, id: hash(lines[i]).slice(0, 16) });
        }
        found.push(...messages);
      } catch { /* a session can disappear during rotation */ }
      finally { if (fd !== undefined) fs.closeSync(fd); }
      await new Promise(resolve => setImmediate(resolve));
    }
    return found;
  }
  return { read, exclude };
}
