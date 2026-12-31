// Checks and updates the coding tools on this computer. The caller owns the route boundary;
// this module accepts only fixed tool IDs and fixed argv lists.
import fs from 'node:fs';
import path from 'node:path';
import { exec } from './projects/cli.mjs';

export const TOOL_UPDATE_CHECK_MS = 24 * 60 * 60 * 1000;
export const TOOL_SPECS = Object.freeze({
  claude: { name: 'Claude Code', executable: 'claude', package: '@anthropic-ai/claude-code', command: ['update'] },
  codex: { name: 'Codex', executable: 'codex', package: '@openai/codex', command: ['update'] },
  antigravity: { name: 'Antigravity', executable: 'agy', package: null, command: ['update'] },
  opencode: { name: 'OpenCode', executable: 'opencode', package: 'opencode-ai', command: ['upgrade'] },
});

export function parseToolVersion(text) {
  const m = /(?:^|[^\d])v?(\d+\.\d+\.\d+)(?:[^\d]|$)/.exec(String(text ?? '').trim());
  return m?.[1] || null;
}
export function compareToolVersions(a, b) {
  const x = parseToolVersion(a), y = parseToolVersion(b);
  if (!x || !y) return null;
  const aa = x.split('.').map(Number), bb = y.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] > bb[i] ? 1 : -1;
  return 0;
}

function installedPackage(cli, wanted) {
  if (!wanted || !cli?.cmd) return null;
  let target = cli.cmd;
  if (cli.pre?.length && /\.(?:mjs|cjs|js)$/i.test(cli.pre[0])) target = cli.pre[0];
  try { target = fs.realpathSync(target); } catch { return null; }
  for (let dir = path.dirname(target); ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json');
    try {
      const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (pkg.name === wanted && typeof pkg.version === 'string') return pkg.version;
    } catch {}
    if (path.dirname(dir) === dir) return null;
  }
}

export function createToolUpdates({ resolveCli, env = process.env, configDir, now = () => Date.now(),
  fetchImpl = fetch, run = exec, isBusy = async () => 0, pollMs = 1000, timeoutMs = 120_000 } = {}) {
  let checkedAt = 0, cached = null, checking = null, updating = null;
  const cancellations = new Set();
  const stateFile = configDir ? path.join(configDir, 'tool-update-state.json') : null;
  if (stateFile) try {
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (saved && Number.isFinite(saved.checkedAt) && Array.isArray(saved.tools)) {
      checkedAt = saved.checkedAt;
      const tools = saved.tools.filter((x) => x && Object.hasOwn(TOOL_SPECS, x.id));
      cached = { checkedAt, tools, updates: tools.filter((x) => x?.available === true && !x.dismissed) };
    }
  } catch {}
  const save = () => {
    if (!stateFile || !cached) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ checkedAt, tools: cached.tools }), { mode: 0o600 });
      fs.renameSync(tmp, stateFile);
    } catch {}
  };
  const versionOf = async (id) => {
    const spec = TOOL_SPECS[id], cli = resolveCli?.(spec.executable);
    if (!spec || !cli) return null;
    const r = await run(cli, ['--version'], { env, timeout: 10_000 });
    return r?.ok ? parseToolVersion(r.stdout) : null;
  };
  async function inspect({ force = false } = {}) {
    if (!force && cached && now() - checkedAt < TOOL_UPDATE_CHECK_MS) return cached;
    if (checking) return checking;
    checking = (async () => {
      const tools = [];
      for (const [id, spec] of Object.entries(TOOL_SPECS)) {
        const cli = resolveCli?.(spec.executable);
        if (!cli) continue;
        const version = await versionOf(id);
        const installedFrom = installedPackage(cli, spec.package);
        let newest = null, sourceKnown = !!(installedFrom && version && installedFrom === version);
        if (sourceKnown) {
          try {
            const response = await fetchImpl(`https://registry.npmjs.org/${spec.package}/latest`, {
              headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10_000),
            });
            if (response.ok) {
              const data = await response.json();
              if (data?.name === spec.package && parseToolVersion(data.version) === data.version) newest = data.version;
            }
          } catch {}
        }
        const comparison = newest && version ? compareToolVersions(newest, version) : null;
        const wasDismissed = cached?.tools?.find((x) => x.id === id)?.dismissed && cached.tools.find((x) => x.id === id)?.newest === newest;
        tools.push({ id, name: spec.name, version, newest, sourceKnown, available: comparison === 1, dismissed: !!wasDismissed,
          status: comparison === 1 ? 'Update' : comparison === 0 ? 'Up to date' : newest ? 'Up to date' : 'Newest version not known' });
      }
      checkedAt = now();
      cached = { tools, checkedAt, updates: tools.filter((t) => t.available && !t.dismissed) };
      save();
      return cached;
    })().finally(() => { checking = null; });
    return checking;
  }
  const status = async (options) => inspect(options);
  async function apply(id, { wait = false, isCancelled = () => false } = {}) {
    if (!Object.hasOwn(TOOL_SPECS, id)) return { ok: false, message: 'That tool cannot be updated here.' };
    if (updating) return { ok: false, status: 'busy', message: 'An update is already running.' };
    const spec = TOOL_SPECS[id], cli = resolveCli?.(spec.executable);
    if (!cli) return { ok: false, message: `${spec.name} is not installed here.` };
    updating = id;
    try {
      let count = Number(await isBusy(id)) || 0;
      if (count && !wait) return { ok: false, status: 'busy', running: count, message: `${spec.name} is working in ${count} ${count === 1 ? 'chat' : 'chats'}. Update when they are done?` };
      const end = now() + timeoutMs;
      while (count) {
        if (isCancelled()) return { ok: false, status: 'cancelled', message: 'Update cancelled.' };
        if (now() >= end) return { ok: false, status: 'timeout', command: `${spec.executable} ${spec.command.join(' ')}`, message: `${spec.name} is still working. Run the command by hand when it is done.` };
        await new Promise((r) => setTimeout(r, pollMs));
        count = Number(await isBusy(id)) || 0;
      }
      if (isCancelled()) return { ok: false, status: 'cancelled', message: 'Update cancelled.' };
      const before = await versionOf(id);
      if (!before) return { ok: false, command: `${spec.executable} ${spec.command.join(' ')}`, message: `Crew could not read the current ${spec.name} version. Run the command by hand.` };
      const result = await run(cli, spec.command, { env, timeout: timeoutMs });
      const version = await versionOf(id);
      if (result?.ok && version && compareToolVersions(version, before) === 1) {
        cached = null;
        checkedAt = 0;
        return { ok: true, version, message: `${spec.name} is now ${version}.` };
      }
      return { ok: false, version, command: `${spec.executable} ${spec.command.join(' ')}`, message: `Crew could not confirm that ${spec.name} updated. Run the command by hand.` };
    } catch {
      return { ok: false, command: `${spec.executable} ${spec.command.join(' ')}`, message: `Crew could not confirm that ${spec.name} updated. Run the command by hand.` };
    } finally { updating = null; cancellations.delete(id); }
  }
  function cancel(id) {
    if (updating !== id) return false;
    cancellations.add(id);
    return true;
  }
  function later(id) {
    if (!cached || !Object.hasOwn(TOOL_SPECS, id)) return false;
    const tool = cached.tools.find((x) => x.id === id);
    if (!tool?.available) return false;
    tool.dismissed = true;
    cached.updates = cached.tools.filter((x) => x.available && !x.dismissed);
    save();
    return true;
  }
  const applyTool = async (id, options = {}) => apply(id, { ...options, isCancelled: () => cancellations.has(id) });
  return { status, check: () => inspect({ force: true }), apply: applyTool, cancel, later };
}
