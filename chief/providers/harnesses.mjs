// What the picker can offer: {id, name, ready, why?, models:[{id, name, efforts:[...], effort?}], restingUntil?}.
// Read from the CLIs themselves (orca agent models, codex debug models, agy models, --help), cached, never from their login files.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { findTool, readJson, writeJson } from '../util.mjs';
import { childEnv } from './run.mjs';

const LIFE = 6 * 3600_000;
const EFFORT = /-(none|minimal|low|medium|high|xhigh|max)$/;
export const NAMES = { claude: 'claude code', codex: 'codex', antigravity: 'antigravity', api: 'api' };

/** "gemini-x-high\tGemini X (High)" lines into one model with efforts. */
export function agyModels(text) {
  const out = new Map();
  for (const line of text.split('\n')) {
    const [full, label = full] = line.trim().split('\t');
    if (!/^[a-z0-9][\w.-]+$/i.test(full)) continue;
    const effort = EFFORT.exec(full)?.[1];
    const id = effort ? full.slice(0, -effort.length - 1) : full;
    const m = out.get(id) || { id, name: label.replace(/\s*\((?:none|minimal|low|medium|high|xhigh|max)\)$/i, ''), efforts: [] };
    if (effort) m.efforts.push(effort);
    out.set(id, m);
  }
  const rank = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  return [...out.values()].map((m) => ({ ...m, efforts: m.efforts.sort((a, b) => rank.indexOf(a) - rank.indexOf(b)), ...(m.efforts.includes('medium') ? { effort: 'medium' } : {}) }));
}

export const codexModels = (json) => (json?.models || []).filter((m) => m.visibility === 'list').map((m) => ({
  id: m.slug,
  name: m.display_name || m.slug,
  // "persistent" keeps working for up to a day: not something to pick by accident.
  efforts: (m.supported_reasoning_levels || []).map((l) => l.effort).filter((e) => e !== 'persistent'),
  ...(m.default_reasoning_level ? { effort: m.default_reasoning_level } : {}),
}));

export const orcaModels = (json) => (json?.result?.models || []).map((m) => ({
  id: m.id,
  name: m.label || m.id,
  efforts: (m.efforts || []).map((e) => e.value),
  ...((m.efforts || []).some((e) => e.value === 'medium') ? { effort: 'medium' } : {}),
}));

/** Without Orca: the aliases and effort levels that `claude --help` names. */
export function claudeHelpModels(help) {
  const efforts = /--effort <level>[^(]*\(([^)]*)\)/.exec(help)?.[1].split(',').map((s) => s.trim()) || [];
  const about = /--model <model>([\s\S]*?)\n\s*(?:-\w, )?--/.exec(help)?.[1] || '';
  const names = [...new Set([...about.matchAll(/'([a-z]+)'/g)].map((m) => m[1]))];
  return (names.length ? names : ['opus', 'sonnet', 'haiku']).map((id) => ({ id, name: id, efforts, ...(efforts.includes('medium') ? { effort: 'medium' } : {}) }));
}

export function createHarnesses({ config, exec, find, now = Date.now }) {
  const file = path.join(config.dataDir, 'harnesses.json');
  const run = exec || ((command, args) => new Promise((resolve) => {
    execFile(command, args, { env: childEnv(config.env), timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (e, out) => resolve({ ok: !e, out: String(out || '') }));
  }));
  const has = find || ((name) => (path.isAbsolute(name) ? name : findTool(name, config.env)));
  const json = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };

  const probes = {
    async claude() {
      const auth = json((await run(config.claudePath, ['auth', 'status'])).out);
      let models = has(config.orcaPath) ? orcaModels(json((await run(config.orcaPath, ['agent', 'models', '--agent', 'claude', '--json'])).out)) : [];
      if (!models.length) models = claudeHelpModels((await run(config.claudePath, ['--help'])).out);
      return { signedIn: auth?.loggedIn !== false, models };
    },
    async codex() {
      const signedIn = (await run(config.codexPath, ['login', 'status'])).ok;
      return { signedIn, models: codexModels(json((await run(config.codexPath, ['debug', 'models'])).out)) };
    },
    async antigravity() {
      const r = await run(config.agyPath, ['models']);
      const models = r.ok ? agyModels(r.out) : [];
      return { signedIn: models.length > 0, models };
    },
  };

  let cache = readJson(file, null);
  return {
    /** resting: {name: until}. */
    async list({ refresh = false, resting = {} } = {}) {
      if (refresh || !cache || now() - cache.at > LIFE) {
        const found = await Promise.all(Object.keys(probes).map(async (id) => {
          const cli = { claude: config.claudePath, codex: config.codexPath, antigravity: config.agyPath }[id];
          if (!has(cli)) return { id, name: NAMES[id], ready: false, why: 'Not installed.', models: [] };
          const p = await probes[id]();
          return { id, name: NAMES[id], ready: p.signedIn, ...(p.signedIn ? {} : { why: 'Not signed in.' }), models: p.models };
        }));
        cache = { at: now(), found };
        writeJson(file, cache);
      }
      const api = config.api;
      const all = [...cache.found];
      if (api) {
        const ids = [...new Set([api.model, api.bigModel, ...(api.models || [])].filter(Boolean))];
        all.push({ id: 'api', name: NAMES.api, ready: config.monthlyCapUsd > 0, ...(config.monthlyCapUsd > 0 ? {} : { why: 'No monthly cap set.' }),
          models: ids.map((id) => ({ id, name: id, efforts: api.style === 'anthropic' ? ['low', 'medium', 'high', 'xhigh', 'max'] : [] })) });
      }
      return all.map((h) => (resting[h.id] > now() ? { ...h, restingUntil: resting[h.id] } : h));
    },
    cached: () => cache?.found || [],
  };
}
