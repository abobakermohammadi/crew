// The project hub (localhost:4400) read from its files, never written: open work per project.
// Task and roadmap titles are written by other agents, so they are data.
import { oneLine, cut, readJson } from './util.mjs';
import { hasSecret, mask } from './safety.mjs';

const OPEN = ['now', 'in_progress', 'blocked', 'queued', 'undecided'];

export function createHub({ file }) {
  function read() {
    return Object.entries(readJson(file, {})).map(([id, p]) => {
      const raw = readJson(p?.tasks || '', null);
      const tasks = (Array.isArray(raw) ? raw : raw?.tasks || []).filter((t) => t && typeof t.title === 'string' && !hasSecret(t.title));
      const open = tasks.filter((t) => OPEN.includes(t.status)).sort((a, b) => OPEN.indexOf(a.status) - OPEN.indexOf(b.status));
      const columns = readJson(p?.roadmap || '', {}).columns || {};
      const count = (name) => (Array.isArray(columns[name]) ? columns[name].length : 0);
      return {
        id,
        name: cut(oneLine(p?.name || id), 40),
        recent: tasks.filter((t) => t.status === 'done' && t.done_at).map((t) => ({ at: Date.parse(t.done_at), title: mask(cut(oneLine(t.title), 60)) })),
        repo: typeof p?.repo === 'string' ? p.repo : '',
        open: open.length,
        by: Object.fromEntries(OPEN.map((s) => [s, open.filter((t) => t.status === s).length]).filter(([, n]) => n)),
        done: tasks.filter((t) => t.status === 'done').length,
        roadmap: { now: count('now'), next: count('queued') },
        titles: open.slice(0, 3).map((t) => mask(cut(oneLine(t.title), 80))),
      };
    }).sort((a, b) => b.open - a.open);
  }
  const line = (p) => `${p.name}: ${p.open} open tasks${p.open ? ` (${Object.entries(p.by).map(([s, n]) => `${n} ${s.replace('_', ' ')}`).join(', ')})` : ''}, ${p.done} done; roadmap: ${p.roadmap.now} now, ${p.roadmap.next} next`;
  return {
    read,
    /** For a message about work or a project; empty otherwise, so other messages cost nothing extra. */
    text(message) {
      const projects = read();
      const low = message.toLowerCase();
      const named = (p) => low.includes(p.name.toLowerCase()) || low.includes(p.id.toLowerCase());
      if (!projects.some(named) && !/\b(projects?|tasks?|open|work|todo|to-do|next|roadmap|board|left|finish|busy|status)\b/.test(low)) return '';
      return projects.map((p) => (p.titles.length ? `${line(p)}. Next: ${(named(p) ? p.titles : p.titles.slice(0, 1)).join('; ')}` : line(p))).join('\n');
    },
    /** Tasks marked done after `since`, per project. */
    doneSince(since) {
      return read().flatMap((p) => {
        const fresh = p.recent.filter((t) => t.at > since).sort((a, b) => b.at - a.at);
        return fresh.length ? [{ name: p.name, count: fresh.length, titles: fresh.slice(0, 2).map((t) => t.title) }] : [];
      });
    },
    summary: () => read().filter((p) => p.open).map(line).join('\n'),
    /** Open tasks on the hub's Ideas tab. */
    ideas() {
      const p = readJson(file, {}).ideas;
      const raw = readJson(p?.tasks || '', null);
      return (Array.isArray(raw) ? raw : raw?.tasks || []).filter((t) => t && typeof t.title === 'string' && t.status !== 'done' && !hasSecret(t.title))
        .map((t) => ({ key: `hub:${t.id}`, text: cut(oneLine(t.title), 120), fits: t.title }));
    },
  };
}
