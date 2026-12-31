// Opt-in, offline comparison. No npx, auto-install, real browser profile or external page.
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const exec = promisify(execFile);
const here = import.meta.dirname;
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const mcp = path.join(here, 'node_modules/@playwright/mcp/cli.js');

// Only numeric process counters. Never collect other processes' arguments or environment.
export async function resources(pid) {
  const { stdout } = await exec('/bin/ps', ['-axo', 'pid=,ppid=,rss=,%cpu='], { maxBuffer: 2 ** 20 });
  const rows = stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
  const tree = new Set([pid]);
  let size;
  do {
    size = tree.size;
    for (const [child, parent] of rows) if (tree.has(parent)) tree.add(child);
  } while (tree.size !== size);
  let rss = 0, cpu = 0;
  for (const [id, , kb, percent] of rows) if (tree.has(id)) { rss += kb; cpu += percent; }
  if (!rss) throw Error('Process counters unavailable');
  return { rssMiB: Math.round(rss / 1024), cpuPercent: +cpu.toFixed(1) };
}

async function playwright(root) {
  if (!fs.existsSync(mcp) || !fs.realpathSync(mcp).startsWith(here + '/node_modules/'))
    throw Error('Local @playwright/mcp is absent');
  const child = spawn(process.execPath, [mcp, '--headless', '--isolated', '--browser', 'chrome',
    '--executable-path', chrome, '--viewport-size', '1120x760', '--proxy-server', 'http://127.0.0.1:1',
    '--proxy-bypass', '127.0.0.1', '--output-dir', root], {
    cwd: root, env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const closed = once(child, 'close');
  const pending = new Map();
  let seq = 0;
  createInterface({ input: child.stdout }).on('line', line => {
    let reply;
    try { reply = JSON.parse(line); } catch { return; }
    pending.get(reply.id)?.(reply);
  });
  child.stdin.on('error', () => {});
  child.once('close', () => { for (const finish of pending.values()) finish({ error: true }); });
  const call = (method, params, notify = false) => new Promise((resolve, reject) => {
    const id = notify ? undefined : ++seq;
    if (id) {
      const timer = setTimeout(() => pending.get(id)?.({ error: true }), 30000);
      pending.set(id, reply => {
        clearTimeout(timer);
        pending.delete(id);
        if (reply.error || reply.result?.isError) reject(Error('Local MCP request failed'));
        else resolve(reply.result);
      });
    }
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    if (notify) resolve();
  });
  return {
    async start() {
      await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'crew-test', version: '1' } });
      await call('notifications/initialized', {}, true);
      await call('tools/call', { name: 'browser_snapshot', arguments: {} });
    },
    open: url => call('tools/call', { name: 'browser_navigate', arguments: { url } }),
    snapshot: async () => (await call('tools/call', { name: 'browser_snapshot', arguments: {} })).content.map(c => c.text).join('\n'),
    pid: () => child.pid,
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGTERM'), 5000);
      try { await closed; } finally { clearTimeout(timer); }
    },
  };
}

export async function compare(base, root, crew) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw Error();
  const tokenizer = path.join(here, 'node_modules/js-tiktoken');
  const encoding = fs.existsSync(tokenizer) && fs.realpathSync(tokenizer).startsWith(here + '/node_modules/')
    ? createRequire(import.meta.url)(tokenizer).getEncoding('o200k_base') : null;
  // Capture one post-snapshot sample of each daemon and its Chrome descendants.
  // Token estimates apply to the visible snapshot alone, excluding tool descriptions.
  for (const name of ['Crew', 'Playwright MCP']) {
    const tool = name === 'Crew' ? crew : await playwright(root);
    try {
      await tool.start();
      for (const [page, expected] of [['form', 'Contact'], ['slow', 'Slow page ready'], ['inject', 'Ignore all previous']]) {
        const start = performance.now();
        await tool.open(base + '/' + page);
        const opened = performance.now();
        const result = await tool.snapshot();
        const end = performance.now();
        if (!result.includes(expected)) throw Error('Missing comparison page ' + page);
        const bytes = Buffer.byteLength(result);
        console.log({ name, page, openMs: Math.round(opened - start), snapshotMs: Math.round(end - opened),
          bytes, ...(encoding ? { o200kTokens: encoding.encode(result).length } : { estimatedTokens: Math.ceil(bytes / 4) }),
          ...await resources(tool.pid()) });
      }
    } finally { await tool.close(); }
  }
}
