import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { after } from 'node:test';
import { createChief } from '../chief.mjs';
import { loadChiefConfig } from '../config.mjs';
import { ProviderError } from '../providers/limits.mjs';

const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
export function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-test-'));
  made.push(dir);
  return dir;
}
export function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

export function vault() {
  const v = tmp();
  write(v, 'projects/dojo.md', '# Dojo\n\nA martial arts class booking app.\n');
  write(v, 'projects/sundial.md', '# Sundial\n\nA link in bio tool for small shops.\n');
  write(v, 'owner/preferences.md', '# Preferences\n\nHe likes short answers about bookings.\n');
  return v;
}

export function config(extra = {}) {
  const dir = tmp();
  return loadChiefConfig({ env: { HOME: dir, PATH: '' }, configDir: dir, overrides: { vault: vault(), rulesFile: path.join(dir, 'none.md'), machine: 'mac', ...extra } });
}

export function gateway(agents) {
  const g = {
    sent: [],
    agents: agents || [
      { id: 'a1', tool: 'Claude', project: 'dojo', title: 'fix booking', doing: 'running tests', state: 'working', canSend: true, at: 1 },
      { id: 'a2', tool: 'Codex', project: 'sundial', title: 'landing page', doing: '', state: 'done', canSend: true, at: 1 },
    ],
    state: async () => ({ agents: g.agents }),
    chat: async () => ({ messages: [{ role: 'agent', text: 'done' }] }),
    send: async (m) => void g.sent.push(m),
  };
  return g;
}

/** A provider that answers from `say` (string, or a function of the request) and records what it got. */
export function fake(name, say = 'ok', extra = {}) {
  const p = {
    name,
    label: name[0].toUpperCase() + name.slice(1),
    calls: [],
    say,
    async ask(request) {
      p.calls.push(request);
      const out = typeof p.say === 'function' ? await p.say(request) : p.say;
      if (out instanceof ProviderError) throw out;
      request.onText?.(out);
      return { text: out, model: `${name}-model`, usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 } };
    },
    ...extra,
  };
  return p;
}

export function chief({ say, providers, conf, ...deps } = {}) {
  const g = deps.gateway || gateway();
  const claude = fake('claude', say);
  const list = providers || [claude];
  const c = createChief({ config: conf || config(), providers: list, exec: async () => ({ ok: false, out: '' }), find: () => null, ...deps, gateway: g });
  after(() => c.close());
  c.say = async (text, opts) => {
    await c.send({ text, ...opts });
    await c.idle();
    return (await c.chat({ limit: 100 })).messages;
  };
  c.last = async () => (await c.chat({ limit: 100 })).messages.at(-1);
  return { c, g, claude };
}

/** A pretend child process: prints the given JSON lines, records argv, env and stdin. */
export function fakeSpawn(lines, { code = 0, stderr = '' } = {}) {
  const calls = [];
  const spawnImpl = (command, args, options) => {
    const child = new EventEmitter();
    const call = { command, args, options, input: '' };
    calls.push(call);
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    child.stdin = new Writable({
      write(chunk, _, done) {
        call.input += chunk;
        done();
      },
      final(done) {
        done();
        setImmediate(() => {
          child.stderr.end(stderr);
          child.stdout.on('end', () => setImmediate(() => child.emit('close', code)));
          child.stdout.end(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
        });
      },
    });
    return child;
  };
  return { spawnImpl, calls };
}

export const texts = (messages) => messages.map((m) => m.text).join('\n');
