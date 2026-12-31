// The owner's pick of harness, model and effort: for one message, for Chief, or for a project.
// Also reads it from their words: "/model codex high", "use opus for this one", "use codex for harbor".
import path from 'node:path';
import { normal, readJson, writeJson } from '../util.mjs';
import { NAMES } from './harnesses.mjs';

const ALIAS = { claude: 'claude', 'claude code': 'claude', codex: 'codex', agy: 'antigravity', antigravity: 'antigravity', gemini: 'antigravity', api: 'api' };
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const CLAUDE_FAMILY = ['opus', 'sonnet', 'haiku', 'fable'];

/** null = not a switch at all. {show:true} = open the picker. */
export function parseSwitch(message, harnesses = []) {
  const m = /^(\/model\b|(?:please )?(?:use|switch to))\s*(.*?)\.?$/i.exec(message.trim());
  if (!m) return null;
  let rest = ` ${m[2].toLowerCase().trim()} `;
  let scope = 'chat', project;
  rest = rest.replace(/\s(?:just )?(?:for )?(?:this one|this message|once|one time)\s/, () => ((scope = 'message'), ' '));
  rest = rest.replace(/\s(?:for|in|on) (?:the )?(?:project )?([\w.-]+)(?: project)?\s$/, (all, name) => {
    if (name === 'chief' || name === 'this') return ' ';
    scope = 'project';
    project = name;
    return ' ';
  });
  rest = rest.replace(/\sfor (?:this )?chat\s/, ' ').trim();
  if (!rest) return m[1].toLowerCase() === '/model' ? { show: true } : null;
  if (/^(default|auto|the default)$/.test(rest)) return { scope, project, clear: true };

  const pick = {};
  const words = rest.replace(/\beffort\b/g, ' ').replace(/\bclaude code\b/, 'claude').split(/\s+/).filter(Boolean);
  const all = harnesses.flatMap((h) => h.models.map((model) => ({ harness: h.id, model })));
  const flat = (s) => normal(s).replace(/ /g, '');
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (ALIAS[word]) pick.harness = ALIAS[word];
    else if (EFFORTS.includes(word)) pick.effort = word;
    else {
      // A model: its id or name, possibly two words ("opus 5.6").
      const two = flat(`${word}${words[i + 1] || ''}`);
      const exact = (w) => all.find((x) => flat(x.model.id) === w || flat(x.model.name) === w);
      let found = words[i + 1] && exact(two);
      if (found) i++;
      found ||= exact(flat(word));
      if (found) Object.assign(pick, { harness: pick.harness || found.harness, model: found.model.id });
      else if (CLAUDE_FAMILY.includes(word)) Object.assign(pick, { harness: 'claude', model: word });
      else return null; // an unknown word: this is a normal sentence ("use codex to fix the bug")
    }
  }
  return { scope, project, ...pick };
}

export const describe = (c) => [c.harness && NAMES[c.harness], c.model, c.effort].filter(Boolean).join(' · ') || 'the default';

export function createChoices({ dataDir }) {
  const file = path.join(dataDir, 'choice.json');
  const s = { chat: null, projects: {}, ...readJson(file, {}) };
  let once = null;
  const clean = ({ harness, model, effort } = {}) => {
    const out = {};
    if (NAMES[harness]) out.harness = harness;
    if (typeof model === 'string' && /^[\w./:-]{1,80}$/.test(model)) out.model = model;
    if (EFFORTS.includes(effort)) out.effort = effort;
    return out;
  };
  return {
    set({ scope = 'chat', project, clear, ...pick }) {
      const next = clear ? null : clean(pick);
      // A change of model or effort alone stays in the current harness.
      const merge = (old) => (!next ? null : next.harness && next.harness !== old?.harness ? next : { ...old, ...next });
      if (scope === 'message') once = next;
      else if (scope === 'project' && project) s.projects[normal(project)] = merge(s.projects[normal(project)]);
      else s.chat = merge(s.chat);
      writeJson(file, s);
      return (scope === 'message' ? once : scope === 'project' ? s.projects[normal(project)] : s.chat) || {};
    },
    project: (name) => s.projects[normal(name)] || null,
    chat: () => s.chat || {},
    /** What applies to this message: once beats project beats Chief's own. Takes the one-off. */
    take(message) {
      const words = ` ${normal(message)} `;
      const named = Object.entries(s.projects).find(([p, v]) => v && words.includes(` ${p} `))?.[1];
      const out = { ...(once?.harness && once.harness !== (named || s.chat)?.harness ? {} : named || s.chat || {}), ...(once || {}) };
      once = null;
      return out;
    },
  };
}
