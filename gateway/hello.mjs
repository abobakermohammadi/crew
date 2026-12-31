// Alfred's first-run welcome state, per-person persistence, topic filtering, and honest tool summary.
// Reads the single topic data file (web/hello.json). Calls no AI model and touches no login files.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Failure } from './errors.mjs';

const DEFAULT_TOPICS_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'hello.json');
const DEVICES = new Set(['mac', 'windows', 'pc', 'iphone', 'mini']);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writePrivate(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

function nonEmptyDir(dir) {
  try {
    return fs.readdirSync(dir).some((name) => !name.startsWith('.'));
  } catch {
    return false;
  }
}

function nonEmptyFile(file) {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

export function normalizeDevice(device) {
  const key = String(device || '').trim().toLowerCase();
  return DEVICES.has(key) ? key : 'mac';
}

export function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

export function formatMetDay(at = Date.now()) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' }).format(new Date(at));
}

function joinList(names) {
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

function shortToolName(tool) {
  const id = String(tool?.id || '').toLowerCase();
  if (id === 'claude') return 'Claude';
  if (id === 'codex') return 'Codex';
  if (id === 'agy' || id === 'antigravity') return 'Antigravity';
  if (id === 'opencode') return 'OpenCode';
  return String(tool?.name || id || 'Tool');
}

/**
 * Turns real tool checks into Alfred's plain opening line, e.g.:
 * "I found Codex and Claude. Antigravity is missing, want it?"
 */
export function summarizeTools(tools = []) {
  const list = Array.isArray(tools) ? tools : [];
  if (!list.length) return 'Checking which tools are on this computer.';
  // Preferred order matches natural reading: Codex, Claude, Antigravity, then any others (like OpenCode).
  const order = { codex: 0, claude: 1, agy: 2, antigravity: 2, opencode: 3 };
  const sorted = [...list].sort((a, b) => (order[String(a.id).toLowerCase()] ?? 9) - (order[String(b.id).toLowerCase()] ?? 9));

  const installed = sorted.filter((t) => t.installed);
  const signedOut = installed.filter((t) => t.signedIn === false);
  const missing = sorted.filter((t) => !t.installed && String(t.id).toLowerCase() !== 'opencode');

  const parts = [];
  if (installed.length) {
    parts.push(`I found ${joinList(installed.map(shortToolName))}.`);
  } else {
    parts.push(`I didn't find ${joinList(missing.map(shortToolName))} on this computer yet.`);
  }
  if (signedOut.length) {
    const names = joinList(signedOut.map(shortToolName));
    parts.push(`${names} ${signedOut.length === 1 ? "isn't" : "aren't"} signed in yet.`);
  }
  if (installed.length && missing.length) {
    const names = joinList(missing.map(shortToolName));
    parts.push(`${names} ${missing.length === 1 ? 'is' : 'are'} missing, want ${missing.length === 1 ? 'it' : 'them'}?`);
  } else if (!installed.length) {
    parts.push('Want to install one?');
  } else if (!signedOut.length) {
    parts.push('Everything found is ready.');
  }
  return parts.join(' ');
}

/** Filters and resolves the single topics list for one device. Never promises features absent on that device. */
export function topicsFor(data, device = 'mac') {
  const dev = normalizeDevice(device);
  const list = Array.isArray(data?.topics) ? data.topics : [];
  return list
    .filter((t) => Array.isArray(t.devices) && t.devices.includes(dev))
    .map((t) => {
      const over = t.byDevice?.[dev] || {};
      return {
        id: t.id,
        label: over.label ?? t.label,
        preview: t.preview || t.id,
        sentences: over.sentences ?? t.sentences ?? [],
        showLabel: Object.hasOwn(over, 'showLabel') ? over.showLabel : (t.showLabel ?? null),
        target: Object.hasOwn(over, 'target') ? over.target : (t.target ?? null),
      };
    });
}

/** True only when Crew itself already has saved history (never triggered by ~/.claude or ~/.codex alone). */
export function detectExisting({ configDir, chiefDir } = {}) {
  if (!configDir) return false;
  const chief = chiefDir || path.join(configDir, 'chief');
  if (nonEmptyFile(path.join(chief, 'conversation.jsonl'))) return true;
  if (nonEmptyDir(path.join(chief, 'memory'))) return true;
  if (nonEmptyDir(path.join(configDir, 'projects', 'runs'))) return true;
  if (nonEmptyFile(path.join(configDir, 'projects', 'jobs.json'))) return true;
  if (nonEmptyFile(path.join(configDir, 'projects', 'resume.json'))) return true;
  if (nonEmptyFile(path.join(configDir, 'logins.json'))) return true;
  if (nonEmptyDir(path.join(configDir, 'rooms'))) return true;
  const view = readJson(path.join(configDir, 'view.json'));
  if (view?.welcomed === true) return true;
  return false;
}

export function createHello({ configDir, chiefDir, topicsFile = DEFAULT_TOPICS_FILE, now = Date.now, onMet = () => {} } = {}) {
  const file = path.join(configDir, 'welcome.json');
  const readData = () => readJson(topicsFile) || { topics: [] };

  function loadState() {
    const saved = readJson(file);
    return saved && typeof saved === 'object' ? saved : {};
  }

  function saveState(next) {
    writePrivate(file, next);
    return next;
  }

  function recordMetIfNeeded(state) {
    if (state.metDay) return state;
    const metDay = formatMetDay(now());
    const next = { ...state, metDay };
    saveState(next);
    Promise.resolve(onMet(`We met on ${metDay}.`)).catch(() => {});
    return next;
  }

  function status({ device = 'mac', replay = false, tools = [] } = {}) {
    const dev = normalizeDevice(device);
    const data = readData();
    const state = loadState();
    const seen = state.seen === true;
    const existing = !seen && detectExisting({ configDir, chiefDir });
    const mode = replay ? 'welcome' : seen ? 'done' : existing ? 'existing' : 'welcome';
    return {
      status: mode,
      seen,
      existing,
      replay: !!replay,
      name: cleanName(state.name || ''),
      metDay: state.metDay || null,
      device: dev,
      greeting: data.greeting,
      intro: data.intro,
      askName: data.askName,
      promptTopic: data.promptTopic,
      doneChoice: data.doneChoice,
      firstStep: data.firstStep,
      quietLine: data.existingLine,
      toolsSummary: summarizeTools(tools),
      tools: (tools || []).map((t) => ({
        id: String(t.id),
        name: String(t.name),
        installed: !!t.installed,
        signedIn: t.signedIn === true ? true : t.signedIn === false ? false : null,
        ready: t.ready === true || (!!t.installed && t.signedIn !== false),
      })),
      topics: topicsFor(data, dev),
    };
  }

  async function act(body = {}, { device = 'mac', tools = [] } = {}) {
    const action = body?.do;
    let state = loadState();
    if (action === 'name') {
      const name = cleanName(body.name);
      state = saveState({ ...state, name });
    } else if (action === 'complete' || action === 'skip') {
      const name = Object.hasOwn(body, 'name') ? cleanName(body.name) : cleanName(state.name || '');
      const metDay = state.metDay || formatMetDay(now());
      const firstMet = !state.metDay;
      state = saveState({
        ...state,
        name,
        seen: true,
        skipped: action === 'skip',
        seenAt: now(),
        metDay,
      });
      if (firstMet) {
        await Promise.resolve(onMet(`We met on ${metDay}.`)).catch(() => {});
      }
    } else if (action === 'dismiss') {
      state = saveState({
        ...state,
        seen: true,
        dismissed: true,
        seenAt: now(),
      });
    } else if (action === 'replay') {
      return status({ device, replay: true, tools });
    } else {
      throw new Failure(400, 'Say name, complete, skip, dismiss or replay.');
    }
    return status({ device, replay: false, tools });
  }

  return { status, act };
}
