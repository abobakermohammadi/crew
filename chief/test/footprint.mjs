// Run on its own, once as "base" and once as "idle" or "used": the difference is what Chief adds to a Node process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mode = process.argv[2] || 'idle';
// What the gateway already has loaded before Chief.
await Promise.all(['node:https', 'node:crypto', 'node:child_process', 'node:fs'].map((m) => import(m)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-foot-'));
let chief;
if (mode !== 'base') {
  const { createChief } = await import('../chief.mjs');
  const gateway = { state: async () => ({ agents: [] }), send: async () => {}, chat: async () => ({ messages: [] }) };
  chief = createChief({ gateway, config: { env: { HOME: dir, PATH: '' }, configDir: dir, overrides: { vault: process.env.FOOT_VAULT || dir } },
    providers: [{ name: 'claude', label: 'Claude', ask: async () => ({ text: 'ok', model: 'x', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }) }] });
  await chief.onState({ agents: [] });
  await chief.tick();
  if (mode === 'used') {
    await chief.send({ text: 'what do you know about my booking app' });
    await chief.idle();
  }
}
for (let i = 0; i < 3; i++) global.gc?.();
await new Promise((r) => setTimeout(r, 300));
console.log(JSON.stringify({ rss: process.memoryUsage.rss() / 1048576, heap: process.memoryUsage().heapUsed / 1048576 }));
chief?.close();
fs.rmSync(dir, { recursive: true, force: true });
