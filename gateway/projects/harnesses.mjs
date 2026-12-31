// Which coding harnesses can run here, with their models and each model's efforts: GET /v1/harnesses.
// Asked of Orca when it runs, else of each maker's own CLI. Nothing typed by a person becomes a flag
// unless it is in this list.
import fs from 'node:fs';
import { childEnv, createOrcaCli, defaultResolver, exec } from './cli.mjs';
import { publicModes } from './modes.mjs';
import { modelNames } from '../names.mjs';
import { slowRun } from '../slow.mjs';

export const HARNESSES = [
  { id: 'claude', name: 'Claude Code', bin: 'claude' },
  { id: 'codex', name: 'Codex', bin: 'codex' },
  { id: 'antigravity', name: 'Antigravity', bin: 'agy' },
  { id: 'opencode', name: 'OpenCode', bin: 'opencode', optional: true }, // listed only where installed
];

export function harnessOf(tool) {
  const t = String(tool || '').toLowerCase();
  if (t.startsWith('opencode')) return 'opencode';
  if (t.startsWith('claude')) return 'claude';
  if (t.startsWith('codex')) return 'codex';
  return t === 'agy' || t.startsWith('antigravity') ? 'antigravity' : null;
}

const ID = /^(?!-)[A-Za-z0-9._:/\[\]-]{1,80}$/;
const EFFORT = /^[a-z]{2,16}$/;
const clip = (s) => String(s).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 60);
const model = (id, name, efforts = [], effort, isDefault = false) => {
  if (name) modelNames.set(id, clip(name));
  const list = efforts.filter((e) => typeof e === 'string' && EFFORT.test(e));
  return { id, name: clip(name || id), efforts: list, ...(list.includes(effort) ? { effort } : {}), isDefault };
};

// Claude Code has no list command; these are the aliases and levels its own --help names.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// The alias always means the newest one; the number is the newest known when this Crew was made.
const CLAUDE_NOW = { opus: 'Opus 5.6', sonnet: 'Sonnet 5.6', haiku: 'Haiku 5.5', fable: 'Fable 5.2' };
const CLAUDE_MODELS = Object.entries(CLAUDE_NOW).map(([id, name], i) => model(id, name, CLAUDE_EFFORTS, undefined, i === 0));

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
/**
 * Antigravity lists every effort as a model of its own ("gemini-4-neon-high", "Gemini Neon (High)"). Here it is one
 * model with efforts, as everywhere else; `variants` keeps the real ids for the launch. The first one listed is its own choice.
 */
export function byEffort(rows) {
  const out = [];
  for (const [id, name] of rows) {
    const m = /^(.+)-(low|medium|high|xhigh|max)$/.exec(id), label = /^(.*\S)\s*\((\w+)\)$/.exec(name || '');
    if (!m || label?.[2].toLowerCase() !== m[2]) {
      out.push(model(id, name));
      continue;
    }
    model(id, name); // a running chat still shows its full name
    let group = out.find((x) => x.variants && x.id === m[1]);
    if (!group) out.push((group = { ...model(m[1], label[1]), effort: m[2], variants: {} }));
    group.variants[m[2]] = id;
    group.efforts = LEVELS.filter((l) => group.variants[l]);
  }
  return out.map((m, i) => ({ ...m, isDefault: i === 0 }));
}

/** `opencode models --verbose`: "provider/model" lines, each followed by its JSON. */
export function openCodeModels(text) {
  const out = [];
  for (const [, id, json] of String(text).matchAll(/^([^\s{}"]+\/[^\s{}"]+)\r?\n(\{[\s\S]*?^\})/gm)) {
    try {
      const m = JSON.parse(json);
      // Only models a coding agent can work with: they answer in text and can use tools.
      if (!ID.test(id) || m.status === 'deprecated' || m.capabilities?.toolcall === false || m.capabilities?.output?.text === false) continue;
      out.push(model(id, m.name, Object.keys(m.variants || {}), undefined, out.length === 0));
    } catch {}
  }
  return out.slice(0, 80);
}

async function fromCli(id, cli, env) {
  const run = (args) => exec(cli, args, { env: childEnv(env), timeout: 15_000 });
  if (id === 'claude') {
    // Only this one field is looked at; the rest of the answer is about the account.
    const signedIn = /"loggedIn"\s*:\s*true/.test((await run(['auth', 'status'])).stdout);
    return { signedIn, models: CLAUDE_MODELS };
  }
  if (id === 'codex') {
    const signedIn = (await run(['login', 'status'])).ok;
    let raw = [];
    try {
      raw = JSON.parse((await run(['debug', 'models'])).stdout).models || [];
    } catch {}
    return {
      signedIn,
      models: raw.filter((m) => m?.visibility !== 'hide' && ID.test(m?.slug || ''))
        .map((m, i) => model(m.slug, m.display_name, (m.supported_reasoning_levels || []).map((l) => l?.effort), m.default_reasoning_level, i === 0)),
    };
  }
  if (id === 'opencode') {
    const r = await exec(cli, ['models', '--verbose'], { env: childEnv(env), timeout: 40_000, cwd: env.HOME });
    const models = openCodeModels(r.stdout);
    return { signedIn: r.ok && models.length > 0, models };
  }
  const r = await run(['models']);
  const models = byEffort(r.stdout.split('\n').map((l) => l.trim().split('\t')).filter((c) => c.length > 1 && ID.test(c[0])));
  return { signedIn: r.ok && models.length > 0, models };
}

const KEPT = 7 * 24 * 3600_000;
/** Full records, cached, and kept in `file` over a restart. `forget()` after a sign-in. */
export function createHarnesses({ env = process.env, home, resolveCli = defaultResolver({ env, home }), orca = createOrcaCli({ env, resolveCli }), ttl = 10 * 60_000, file } = {}) {
  let cache = null;
  let at = 0;
  let running = false; // a look is going on now
  let latest = null; // the last complete answer, good or not

  async function load() {
    const viaOrca = await orca.running();
    const installed = viaOrca ? new Set(((await orca.json(['agent', 'installed'])).result?.agents || []).map((a) => a.id)) : new Set();
    return Promise.all(HARNESSES.filter((h) => !h.optional || resolveCli(h.bin)).map(async (h) => {
      const cli = resolveCli(h.bin);
      const inOrca = !h.optional && installed.has(h.id);
      if (!cli && !inOrca) return { id: h.id, name: h.name, ready: false, why: `${h.name} is not installed here.`, models: [] };
      // Orca's catalog is the one Orca launches from, so it wins when it has one.
      const listed = inOrca ? (await orca.json(['agent', 'models', `--agent=${h.id}`], 30_000)).result?.models : null;
      const own = cli ? await fromCli(h.id, cli, env) : null;
      const models = listed?.length
        ? listed.filter((m) => ID.test(m?.id || '')).map((m) => model(m.id, m.label, (m.efforts || []).map((e) => e?.value), m.defaultEffort, !!m.isDefault))
        : own?.models || [];
      const ready = own ? own.signedIn : true;
      return { id: h.id, name: h.name, ready, ...(ready ? {} : { why: `${h.name} is not signed in here.` }), models };
    }));
  }

  // The last list is shown at once and looked up again behind it: asking every tool takes seconds. Only while
  // every tool in it was ready, so a sign-in made elsewhere is never hidden by an old "not signed in".
  let known = null;
  const good = (list) => Array.isArray(list) && list.length > 0 && list.every((h) => h?.ready && Array.isArray(h.models));
  function read() {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Date.now() - saved.at < KEPT && good(saved.list) ? saved.list : null;
    } catch {
      return null;
    }
  }
  function look() {
    at = Date.now();
    running = true;
    const mine = (cache = slowRun(() => load(), { limit: 20_000 }).then((list) => {
      if (list === null) throw new Error('harness list took too long');
      if (cache === mine) {
        known = good(list) ? list : null;
        latest = list;
        running = false;
      }
      if (file && good(list)) {
        try {
          fs.writeFileSync(`${file}.new`, JSON.stringify({ at: Date.now(), list }), { mode: 0o600 });
          fs.renameSync(`${file}.new`, file);
        } catch {}
      }
      return list;
    }).catch((e) => {
      if (cache === mine) cache = known = null, running = false;
      throw e;
    }));
    return mine;
  }

  return {
    /** What is known now, and never waits: the last list, or none (`looking`) while the first look runs. */
    peek() {
      known ??= cache || !file ? null : read();
      if (!running && (!cache || Date.now() - at > ttl)) look().catch(() => {});
      return { list: known || latest || [], looking: running };
    },
    all() {
      if (cache && (running || Date.now() - at <= ttl)) return known ? Promise.resolve(known) : cache;
      known ??= cache || !file ? null : read();
      const fresh = look();
      if (!known) return fresh;
      fresh.catch(() => {});
      return Promise.resolve(known);
    },
    forget() {
      cache = known = latest = null;
      if (file) fs.rmSync(file, { force: true });
    },
  };
}

/** The contract's shape: [{id, name, ready, why?, models:[{id, name, efforts, effort?}], restingUntil?}], default model first. */
export function publicHarnesses(all, restingUntil = () => undefined) {
  return all.map(({ id, name, ready, why, models }) => ({
    id, name, ready, ...(why ? { why } : {}), modes: publicModes(id),
    models: [...models].sort((a, b) => !!b.isDefault - !!a.isDefault).map((m) => ({ id: m.id, name: m.name, efforts: m.efforts || [], ...(m.effort ? { effort: m.effort } : {}) })),
    ...(restingUntil(id) ? { restingUntil: restingUntil(id) } : {}),
  }));
}

export async function listHarnesses(options = {}) {
  return publicHarnesses(await createHarnesses(options).all(), options.restingUntil);
}

/** The choice as it may be launched, {model?, effort?}, or {why}. Effort is checked against the chosen model. */
export function pick(all, { harness, model: wanted, effort }) {
  const h = all.find((x) => x.id === harness);
  if (!h) return { why: 'There is no such harness.' };
  if (!h.ready) return { why: h.why || `${h.name} is not ready here.` };
  let m = wanted === undefined ? null : h.models.find((x) => x.id === wanted) || h.models.find((x) => x.variants && Object.values(x.variants).includes(wanted));
  if (wanted !== undefined && !m) return { why: `${h.name} does not offer that model here.` };
  if (m?.variants) {
    // The real id holds the effort: an old choice ("gemini-4-neon-low") keeps its own unless another one is asked for.
    if (effort !== undefined && !Object.hasOwn(m.variants, effort)) return { why: 'That model does not offer that effort.' };
    return { model: effort !== undefined ? m.variants[effort] : wanted === m.id ? m.variants[m.effort] : wanted };
  }
  if (effort === undefined) return m ? { model: m.id } : {};
  // An effort needs a model: the default one that has it.
  m ??= h.models.find((x) => x.isDefault && x.efforts.includes(effort)) || h.models.find((x) => x.efforts.includes(effort));
  if (!m?.efforts.includes(effort)) return { why: 'That model does not offer that effort.' };
  return m.variants ? { model: m.variants[effort] } : { model: m.id, effort };
}

const ALIAS = /^(opus|sonnet|haiku|fable)$/;
const family = (a, b) => ALIAS.test(a) && b.split('-').includes(a);

/**
 * What a moved session keeps of its model and effort where it lands: {model?, effort?, missing:[...]}.
 * "claude-haiku-5-5" and the alias "haiku" are the same choice; what is not offered there is left out.
 */
export function carry(all, harness, { model: wanted, effort } = {}) {
  const models = all.find((h) => h.id === harness)?.models || [];
  const real = wanted && models.find((x) => x.variants && Object.values(x.variants).includes(wanted));
  if (real) return { model: wanted, missing: [] };
  const m = wanted && (models.find((x) => x.id === wanted) || models.find((x) => family(x.id, wanted) || family(wanted, x.id)));
  const out = { ...(m ? { model: m.id } : {}), missing: [] };
  if (wanted && !m) out.missing.push('model');
  if (effort) {
    if (m ? m.efforts.includes(effort) : !wanted && models.some((x) => x.efforts.includes(effort))) out.effort = effort;
    else out.missing.push('effort');
  }
  return out;
}

/** Flags for resuming or starting with a choice that came out of pick(). */
export function choiceArgs(harness, { model: m, effort } = {}) {
  if (harness === 'opencode') return [...(m ? ['--model', m] : []), ...(effort ? ['--variant', effort] : [])];
  const out = m ? [`--model=${m}`] : [];
  if (effort) out.push(...(harness === 'codex' ? ['-c', `model_reasoning_effort="${effort}"`] : [`--effort=${effort}`]));
  return out;
}
