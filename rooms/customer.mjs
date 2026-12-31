// Real customer verification: serve kept web apps inside sandbox walls and drive Crew's browser,
// or run README documented commands inside the proof sandbox for CLIs/libraries.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chrome } from '../gateway/browser/chrome.mjs';
import { BrowserDesk } from '../gateway/browser/control.mjs';
import { fence } from '../chief/safety.mjs';
import { firstUseful } from './runner.mjs';

export const CUSTOMER_MAX_STEPS = 25;
export const CUSTOMER_MAX_MS = 6 * 60_000;

const WEB_DEPS = /\b(vite|next|astro|svelte|nuxt|react|react-dom|vue|express|hono|fastify|koa|http-server|serve|parcel|webpack|esbuild|remix)\b/i;
const WEB_SCRIPTS = ['serve', 'preview', 'dev', 'start'];
const HTML_LOCATIONS = ['index.html', 'public/index.html', 'dist/index.html', 'build/index.html', 'src/index.html'];
const README_NAMES = /^readme(?:\.(?:md|markdown|txt))?$/i;
const RUNNABLE = /^(node|npm|pnpm|yarn|bun|python3|pytest|swift|cargo|go|make|\.\/)/;

const read = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};
const existsFile = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};

function tokenize(line) {
  const out = [];
  let cur = '', quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else if (c === quote) quote = null;
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (/\s/.test(c)) {
      if (cur) out.push(cur), (cur = '');
    } else {
      cur += c;
    }
  }
  if (quote) return null;
  if (cur) out.push(cur);
  return out.length ? out : null;
}

/** Extracts safe documented commands from README fenced code blocks. */
export function documentedCommands(readme, binNames = []) {
  const out = [];
  const allowed = new Set(binNames);
  for (const m of String(readme || '').matchAll(/```([^\n]*)\n([\s\S]*?)```/g)) {
    const lang = m[1].trim().toLowerCase();
    const shell = !lang || /^(sh|bash|zsh|shell|console)$/.test(lang);
    if (!shell) continue;
    for (const rawLine of m[2].split('\n')) {
      let line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('$ ')) line = line.slice(2).trim();
      if (!line || /[;&|`><$()]/.test(line)) continue;
      const argv = tokenize(line);
      if (!argv || argv.length > 10) continue;
      if (!RUNNABLE.test(argv[0]) && !allowed.has(argv[0])) continue;
      if (argv[0] === 'npm' && argv[1] === 'install') continue;
      out.push(argv);
      if (out.length >= 5) return out;
    }
  }
  return out;
}

/** Inspects kept code directory to classify web page/app vs CLI/library vs none. */
export function inspectResult(dir) {
  let pkg = null;
  try {
    pkg = JSON.parse(read(path.join(dir, 'package.json')));
  } catch {}
  const html = HTML_LOCATIONS.find((rel) => existsFile(path.join(dir, rel)));
  const scripts = pkg?.scripts || {};
  const deps = Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies }).join(' ');
  const script = WEB_SCRIPTS.find((name) => typeof scripts[name] === 'string' && scripts[name].trim());
  if (script && (html || WEB_DEPS.test(deps) || WEB_DEPS.test(scripts[script]) || nameIsWeb(script))) {
    return { kind: 'web', command: ['npm', 'run', script], rootDir: '.' };
  }
  if (html) {
    return { kind: 'web', command: null, rootDir: path.dirname(html) };
  }

  let readmeName = null;
  try {
    readmeName = fs.readdirSync(dir).find((n) => README_NAMES.test(n) && existsFile(path.join(dir, n)));
  } catch {}
  const readme = readmeName ? read(path.join(dir, readmeName)) : '';
  const bins = typeof pkg?.bin === 'string' ? [pkg.name].filter(Boolean) : pkg?.bin && typeof pkg.bin === 'object' ? Object.keys(pkg.bin) : [];
  const commands = readme ? documentedCommands(readme, bins) : [];
  if (readme && commands.length) {
    return { kind: 'cli', readme, commands };
  }
  if (readme) {
    return { kind: 'cli', readme, commands: [] };
  }
  return { kind: 'none' };
}

const nameIsWeb = (script) => ['serve', 'preview', 'dev'].includes(script);

/** Default fresh-profile browser restricted strictly to `origin`. */
export async function openAgentBrowser(origin, baseDir, makeEngine) {
  const root = fs.mkdtempSync(path.join(baseDir || os.tmpdir(), 'crew-cust-ab-'));
  const desk = new BrowserDesk({
    root: () => root,
    make: makeEngine || ((dir, mine) => new Chrome(dir, mine, origin)),
  });
  const chat = 'customer';
  const close = async () => {
    await desk.sweep(true).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  };
  try {
    const opened = await desk.agent(chat, { op: 'open', value: `${origin}/` });
    if (!opened?.ok) throw new Error(opened?.wait || 'Browser could not open local page');
    return {
      async view() {
        const snap = await desk.agent(chat, { op: 'snapshot' });
        if (!snap?.rows) return { unavailable: true, why: snap?.wait || 'Page unavailable' };
        const pic = await desk.agent(chat, { op: 'picture' }).catch(() => null);
        return { text: snap.text || '', rows: snap.rows, jpeg: pic?.jpeg };
      },
      press: (ref) => desk.agent(chat, { op: 'click', ref }),
      type: (ref, value) => desk.agent(chat, { op: 'fill', ref, value }),
      scroll: (dy) => desk.agent(chat, { op: 'scroll', dy }),
      back: () => desk.agent(chat, { op: 'back' }),
      close,
    };
  } catch (e) {
    await close();
    return { unavailable: true, why: e.message || 'Browser unavailable' };
  }
}

function formatControls(rows = []) {
  return rows.map(([ref, kind, label]) => `[${ref}] ${kind}: ${label}`).join('\n') || '(none)';
}

function complaintsExtra(complaints) {
  if (!complaints.length) return [];
  const text = complaints.map((c) => `- [${c.id}] ${c.title}${c.steps?.length ? ` (Steps: ${c.steps.join(' -> ')})` : ''}`).join('\n');
  return [{ source: 'earlier_complaints', text }];
}

export async function runCustomerSession({ R, customer, dir, runner, browserFactory, ask, now, signal, maxSteps = CUSTOMER_MAX_STEPS, maxMs = CUSTOMER_MAX_MS }) {
  const s = R.store.state;
  const target = inspectResult(dir);
  const openComplaints = Object.values(s.cards).filter((c) => c.complaint && c.column === 'done' && !c.verifiedByCustomer);
  const canTakePicture = customer.harness !== 'antigravity';

  const readOnly = async (rule, proposal) => {
    const extra = [...complaintsExtra(openComplaints)];
    if (rule) extra.push({ source: 'walls', text: `Local server blocked (${rule}). Mode: read only. Proposal: ${proposal}` });
    const value = await ask(R, customer, 'customer', { extra, doing: 'Checking preview (read only)' });
    return { mode: 'read only', rule, proposal, value };
  };

  if (target.kind === 'web') {
    if (!runner.serve) {
      return readOnly('Runner does not provide sandboxed serve().', 'Use runner.serve() inside serveProfile (loopback-only single port, outbound denied).');
    }
    const served = await runner.serve({ cwd: dir, command: target.command, rootDir: target.rootDir, scratch: path.join(R.dir, 'cust-serve'), signal, timeoutMs: maxMs });
    if (served.unavailable) {
      return readOnly(served.rule, served.proposal);
    }
    try {
      const open = browserFactory || ((origin) => openAgentBrowser(origin, path.join(R.dir, 'tmp')));
      const browser = await open(served.url);
      if (browser.unavailable) {
        return readOnly(`Agent browser unavailable (${browser.why}).`, 'Ensure Crew agent browser / local Chrome is available for customer testing.');
      }
      try {
        const deadline = now() + maxMs;
        const history = [];
        let lastValue = null;
        for (let stepNum = 1; stepNum <= maxSteps && now() < deadline; stepNum++) {
          const seen = await browser.view();
          if (seen.unavailable) {
            return readOnly(`Browser view blocked (${seen.why}).`, 'Keep page free of sign-in/private screens during local customer checks.');
          }
          const images = canTakePicture && seen.jpeg ? [{ type: 'image/jpeg', data: seen.jpeg }] : [];
          const extra = [
            { source: 'page', text: `Visible text:\n${seen.text || '(empty)'}\n\nInteractive controls:\n${formatControls(seen.rows)}` },
            ...(history.length ? [{ source: 'steps', text: history.join('\n') }] : []),
            ...complaintsExtra(openComplaints),
            `Step ${stepNum} of ${maxSteps}. Mode: live browser.${stepNum === maxSteps ? ' Last step: answer with step "done".' : ''}`,
          ];
          const v = await ask(R, customer, 'customer', { extra, images, doing: `Using the app (step ${stepNum})` });
          lastValue = v;
          if (!v || v.step === 'done') {
            return { mode: 'tested', value: v, history };
          }
          if (v.step === 'press' && v.ref) {
            const res = await browser.press(v.ref);
            history.push(`Step ${stepNum}: press ${v.ref} -> ${res?.ok ? 'ok' : res?.wait || 'failed'}`);
          } else if (v.step === 'type' && v.ref) {
            const res = await browser.type(v.ref, v.text ?? 'Sample user');
            history.push(`Step ${stepNum}: type "${v.text ?? 'Sample user'}" into ${v.ref} -> ${res?.ok ? 'ok' : res?.wait || 'failed'}`);
          } else if (v.step === 'scroll') {
            const res = await browser.scroll(v.dy ?? 400);
            history.push(`Step ${stepNum}: scroll ${v.dy ?? 400} -> ${res?.ok ? 'ok' : 'failed'}`);
          } else if (v.step === 'back') {
            const res = await browser.back();
            history.push(`Step ${stepNum}: back -> ${res?.ok ? 'ok' : 'failed'}`);
          } else {
            return { mode: 'tested', value: { ...v, step: 'done' }, history };
          }
        }
        return {
          mode: 'tested',
          value: {
            step: 'done',
            say: lastValue?.say || `Finished ${history.length} steps (${now() >= deadline ? 'time limit reached' : 'step limit reached'}).`,
            tried: lastValue?.tried || history.join('; '),
            confused: lastValue?.confused,
            missing: lastValue?.missing,
            complaints: lastValue?.complaints || [],
            resolved: lastValue?.resolved,
            stillBroken: lastValue?.stillBroken,
          },
          history,
        };
      } finally {
        await browser.close().catch(() => {});
      }
    } finally {
      await served.close().catch(() => {});
    }
  }

  if (target.kind === 'cli') {
    const outputs = [];
    let blocked = null;
    for (const cmd of target.commands) {
      if (!runner.check) {
        blocked = { rule: 'Runner does not provide sandboxed check().', proposal: 'Run documented commands in checkProfile sandbox.' };
        break;
      }
      const res = await runner.check({ cwd: dir, command: cmd, scratch: path.join(R.dir, 'cust-check'), signal, timeoutMs: 30_000 });
      if (!res || res.unavailable) {
        blocked = { rule: res?.why || 'Sandbox check unavailable.', proposal: 'Run documented commands inside /usr/bin/sandbox-exec checkProfile.' };
        break;
      }
      outputs.push(`$ ${cmd.join(' ')}\n${res.text}`);
    }
    if (blocked) {
      return readOnly(blocked.rule, blocked.proposal);
    }
    const extra = [
      { source: 'readme', text: target.readme },
      { source: 'commands', text: outputs.join('\n\n') || '(no runnable commands documented in README)' },
      ...complaintsExtra(openComplaints),
    ];
    const value = await ask(R, customer, 'customer', { extra, doing: 'Trying documented commands' });
    return { mode: target.commands.length ? 'tested' : 'read only', value };
  }

  return readOnly();
}

export function formatCustomerReport(value, mode) {
  if (!value) return '';
  const parts = [value.say];
  if (value.tried) parts.push(`Tried: ${value.tried}`);
  if (value.confused) parts.push(`Confused: ${value.confused}`);
  if (value.missing) parts.push(`Missing: ${value.missing}`);
  if (mode === 'read only') parts.push('(read only)');
  return parts.filter(Boolean).join(' ');
}
