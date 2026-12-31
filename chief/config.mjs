// Reads ~/.config/crew/chief.json. Chief never writes it: keys, caps and tokens are typed by the owner.
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, ORDER } from './models.mjs';
import { readJson } from './util.mjs';

/** {style:'anthropic'|'openai', url, key, model, bigModel, models, prices} or null. */
function apiOf(a) {
  if (typeof a?.key !== 'string' || !a.key.trim()) return null;
  const style = a.style === 'openai' ? 'openai' : 'anthropic';
  if (style === 'openai' && !(a.url && a.model)) return null;
  // A key only ever travels encrypted, or to this same computer.
  if (a.url && !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(a.url)) return null;
  return { ...a, style, key: a.key.trim() };
}
const orderOf = (o) => {
  const known = Array.isArray(o) ? [...new Set(o.map((n) => (n === 'agy' ? 'antigravity' : n)).filter((n) => ['claude', 'codex', 'antigravity', 'api'].includes(n)))] : [];
  return known.length ? known : ORDER;
};

export function loadChiefConfig({ env = process.env, configDir, overrides = {} } = {}) {
  const home = env.HOME || os.homedir();
  const dir = configDir || env.CREW_CONFIG_DIR || path.join(home, '.config', 'crew');
  const file = { ...readJson(path.join(dir, 'chief.json'), {}), ...overrides };
  const num = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);
  return {
    home,
    env,
    machine: file.machine || os.hostname().replace(/\.(local|home)$/, ''),
    primary: file.primary ?? process.platform === 'darwin',
    dataDir: file.dataDir || path.join(dir, 'chief'),
    vault: file.vault || path.join(home, 'Work', 'brain'),
    hubFile: file.hubFile || null,
    rulesFile: file.rulesFile || path.join(home, '.claude', 'CLAUDE.md'),
    // The API is off unless a key AND a cap are there, and it only takes over if "order" names it.
    api: apiOf(file.api),
    order: orderOf(file.order),
    monthlyCapUsd: num(file.monthlyCapUsd, 0),
    claudePath: file.claudePath || 'claude',
    codexPath: file.codexPath || 'codex',
    agyPath: file.agyPath || 'agy',
    orcaPath: file.orcaPath || 'orca',
    packTokens: num(file.packTokens, DEFAULTS.packTokens),
    dailyTokens: num(file.dailyTokens, DEFAULTS.dailyTokens),
    callTimeoutMs: num(file.callTimeoutMs, DEFAULTS.callTimeoutMs),
    quietFrom: num(file.quietFrom, DEFAULTS.quietFrom),
    quietTo: num(file.quietTo, DEFAULTS.quietTo),
    maxNotesPerDay: num(file.maxNotesPerDay, DEFAULTS.maxNotesPerDay),
    mediaBytes: num(file.mediaBytes, DEFAULTS.mediaBytes),
    telegram: file.telegram?.token && file.telegram?.ownerChatId ? file.telegram : null,
    sync: file.sync?.remote ? file.sync : null,
  };
}
