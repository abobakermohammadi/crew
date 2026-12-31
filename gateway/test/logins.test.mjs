// Crew's own accounts, against a fake codex and claude in a temporary home. No real login is ever started.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createLogins, folderInUse } from '../projects/logins.mjs';
import { scenario } from '../projects/test/helpers.mjs';

const FAKE = `
const fs = require('node:fs'), path = require('node:path');
const [name, ...args] = process.argv.slice(2);
const dir = process.env.FAKE_DIR, home = process.env[name === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'];
const flag = (f) => fs.existsSync(path.join(dir, f));
const marker = path.join(home, 'signed-in');
const read = () => { try { return fs.readFileSync(marker, 'utf8'); } catch { return null; } };
const say = (x) => process.stdout.write(JSON.stringify(x) + '\\n');
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ name, args, home, key: process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || null }) + '\\n');
const login = () => {
  if (args.includes('--device-auth')) process.stdout.write('Open this link\\n  \\x1b[94mhttps://auth.openai.com/codex/device\\x1b[0m\\nEnter this one-time code\\n  \\x1b[94mABCD-EF123\\x1b[0m\\n');
  if (flag('hang')) return setInterval(() => {}, 1000);
  if (flag('refuse')) process.exit(1);
  fs.writeFileSync(marker, fs.readFileSync(path.join(dir, 'email'), 'utf8'));
};
const limits = () => JSON.parse(fs.readFileSync(path.join(home, 'limits'), 'utf8'));
if (name === 'codex') {
  if (args[0] === 'login') login();
  else if (args[0] === 'logout') fs.rmSync(marker, { force: true });
  else if (args[0] === 'app-server') require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.id === 1) say({ id: 1, result: {} });
    if (m.method === 'account/read') say({ id: m.id, result: { account: read() ? { type: 'chatgpt', email: read() } : null } });
    if (m.method === 'account/rateLimits/read') {
      const [used, reset] = limits();
      say({ id: m.id, result: { rateLimits: { primary: { usedPercent: used, windowDurationMins: 300, resetsAt: reset } } } });
    }
  });
} else if (args[1] === 'login') login();
else if (args[1] === 'logout') fs.rmSync(marker, { force: true });
else if (args[1] === 'status') say({ loggedIn: !!read(), email: read(), orgId: 'o' });
else say({ local_command: 'usage', num_turns: 0, result: 'Current session: 10% used' });
`;

function world(t, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-logins-'));
  const fake = path.join(home, 'fake');
  const dir = path.join(home, '.config', 'crew');
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    fs.writeFileSync(path.join(home, file), text);
  };
  put('fake/cli.cjs', FAKE);
  put('.codex/config.toml', 'model = "x"\n');
  put('.codex/auth.json', 'OWNER SECRET');
  put('.codex/sessions/one.jsonl', 'a chat');
  put('.claude/CLAUDE.md', 'rules');
  put('.claude/projects/p/s.jsonl', 'a chat');
  put('.claude/settings.json', JSON.stringify({ model: 'opus', apiKeyHelper: 'x', env: { ANTHROPIC_API_KEY: 'k', KEEP: '1' } }));
  const env = { PATH: process.env.PATH, FAKE_DIR: fake, OPENAI_API_KEY: 'mine', ANTHROPIC_API_KEY: 'mine' };
  const resolveCli = (name) => ({ cmd: process.execPath, pre: [path.join(fake, 'cli.cjs'), name] });
  const logins = createLogins({ env, home, dir, resolveCli, inUse: async () => false, ...extra });
  t.after(async () => {
    await logins.settled();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const flag = (name, on = true) => (on ? put(`fake/${name}`, '') : fs.rmSync(path.join(fake, name), { force: true }));
  const calls = () => fs.readFileSync(path.join(fake, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const folder = (id, tool = 'codex') => path.join(dir, 'logins', `${tool}-${id}`);
  const add = async (tool = 'codex', email = 'anna.b@team.com', more = {}) => {
    put('fake/email', email);
    const id = await logins.add({ tool, ...more });
    await logins.waitFor(id);
    return id;
  };
  const limit = (id, used, reset) => fs.writeFileSync(path.join(folder(id), 'limits'), JSON.stringify([used, Math.floor(reset / 1000)]));
  return { home, dir, logins, flag, calls, folder, add, limit, put };
}

const wait = async (ok) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(ok(), 'it never happened');
};

test('adding an account signs in inside its own private folder and masks who it is', async (t) => {
  const w = world(t);
  const id = await w.add('codex', 'anna.b@team.com', { name: 'Team Berlin' });
  const [a] = w.logins.list();
  assert.match(id, /^a-[a-f0-9]{16}$/);
  assert.deepEqual([a.label, a.email, a.tool, a.signedIn], ['Team Berlin', 'ann…@team.com', 'codex', true]);
  assert.equal(fs.statSync(w.folder(id)).mode & 0o777, 0o700);
  const login = w.calls().find((c) => c.args[0] === 'login');
  assert.deepEqual([login.home, login.key], [w.folder(id), null]);
  assert.doesNotMatch(JSON.stringify(w.logins.status()) + fs.readFileSync(path.join(w.dir, 'logins.json'), 'utf8'), /anna\.b|SECRET/);
});

test('the owner’s folders are only read: allowlisted settings come along, nothing is linked', async (t) => {
  const w = world(t);
  w.put('.codex/config.toml', 'model = "x"\nnotify = ["run", "me"]\n[mcp_servers.a]\nenv = { KEY = "s3cret" }\n');
  w.put('.codex/hooks.json', '{"s3cret":1}');
  w.put('elsewhere', 's3cret');
  fs.symlinkSync(path.join(w.home, 'elsewhere'), path.join(w.home, '.codex/AGENTS.md'));
  const codex = await w.add('codex');
  const claude = await w.add('claude', 'bo@team.com');
  const inside = w.folder(codex);
  assert.equal(fs.readFileSync(path.join(inside, 'config.toml'), 'utf8'), 'model = "x"\n');
  for (const name of ['auth.json', 'hooks.json', 'AGENTS.md', 'sessions']) assert.ok(!fs.existsSync(path.join(inside, name)), name);
  const c = w.folder(claude, 'claude');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c, 'settings.json'), 'utf8')), { model: 'opus' });
  assert.equal(fs.readFileSync(path.join(c, 'CLAUDE.md'), 'utf8'), 'rules');
  assert.ok(!fs.existsSync(path.join(c, 'projects')));
  // A link left from before is taken away at the next launch, so nothing is written through it.
  fs.symlinkSync(path.join(w.home, '.codex/sessions'), path.join(inside, 'sessions'));
  await w.logins.launch(codex, async (env) => fs.mkdirSync(path.join(env.CODEX_HOME, 'sessions'), { recursive: true }));
  assert.ok(fs.lstatSync(path.join(inside, 'sessions')).isDirectory());
  await w.logins.settled();
});

// ---- finding 4: a fixed account never gives way by itself ----

test('a fixed account that is signed out or removed stops; it is never swapped for another', async (t) => {
  const w = world(t);
  const [a, b] = [await w.add('codex', 'a@t.com'), await w.add('codex', 'b@t.com')];
  await w.logins.settled();
  w.logins.setDefault({ tool: 'codex', account: a, project: 'p1' });
  w.logins.setDefault({ tool: 'codex', account: a, chat: 'session-1' });
  const file = path.join(w.dir, 'logins.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.accounts.find((x) => x.id === a).signedOut = true;
  fs.writeFileSync(file, JSON.stringify(data));
  const gone = (e) => e.code === 'account_unavailable';
  assert.throws(() => w.logins.pick('codex', { project: 'p1' }), gone);
  assert.throws(() => w.logins.follow('codex', 'session-1'), gone);
  assert.equal(w.logins.pick('codex'), b);
  await w.logins.remove(a, true);
  assert.throws(() => w.logins.pick('codex', { project: 'p1' }), gone);
  assert.throws(() => w.logins.follow('codex', 'session-1'), gone);
});

test('a chat stays on its recorded account and project', async (t) => {
  const w = world(t);
  const [a, b] = [await w.add('codex', 'a@t.com'), await w.add('codex', 'b@t.com')];
  assert.equal(w.logins.follow('codex', 'session-old'), undefined);
  w.logins.record('session-new', { account: b, project: 'p1' });
  assert.equal(w.logins.follow('codex', 'session-new').account, b);
  w.logins.setDefault({ tool: 'codex', account: a });
  assert.equal(w.logins.follow('codex', 'session-new').account, b);
  assert.equal(w.logins.follow('codex', 'session-run', { login: a, project: 'p2' }).project, 'p2');
});

test('automatic choice can begin with the normal login and use an available account', async (t) => {
  const w = world(t);
  const a = await w.add('codex', ['a', 't.com'].join('@'));
  w.logins.setDefault({ tool: 'codex', chat: 'existing', account: 'auto', useAll: true });
  const selected = w.logins.follow('codex', 'existing');
  assert.deepEqual([selected.account, selected.from, selected.allowed], [a, 'default', true]);
});

// ---- finding 5: only one conversation moves, and only when allowed ----

test('a conversation moves only when chosen or allowed, and only that one file', async (t) => {
  const w = world(t);
  const session = '0199aaaa-bbbb-cccc';
  w.put(`.codex/sessions/2026/12/30/rollout-x-${session}.jsonl`, 'mine');
  const [a, b] = [await w.add('codex', 'a@t.com'), await w.add('codex', 'b@t.com')];
  const rel = `sessions/2026/12/30/rollout-x-${session}.jsonl`;
  const run = (env) => env.CODEX_HOME;
  await assert.rejects(w.logins.launch(a, run, { session }), (e) => e.code === 'account_move');
  w.logins.setDefault({ tool: 'codex', account: a, chat: session });
  await w.logins.launch(a, run, w.logins.follow('codex', session));
  assert.equal(fs.readFileSync(path.join(w.folder(a), rel), 'utf8'), 'mine');
  assert.ok(!fs.existsSync(path.join(w.folder(a), 'sessions/one.jsonl')));
  assert.ok(!fs.existsSync(path.join(w.folder(b), rel)));
  fs.appendFileSync(path.join(w.folder(a), rel), ' and more');
  await w.logins.launch(b, run, { session, from: a, allowed: true });
  assert.equal(fs.readFileSync(path.join(w.folder(b), rel), 'utf8'), 'mine and more');
  assert.equal(fs.readFileSync(path.join(w.home, '.codex', rel), 'utf8'), 'mine');
});

test('with all accounts allowed, a chat at its limit goes on with another; without, it waits', async (t) => {
  const w = world(t);
  const [a, b] = [await w.add('codex', 'a@t.com'), await w.add('codex', 'b@t.com')];
  w.limit(a, 99, Date.now() + 3600_000);
  w.limit(b, 1, Date.now() + 3600_000);
  w.logins.list();
  await w.logins.settled();
  w.logins.record('session-2', { account: a });
  assert.throws(() => w.logins.follow('codex', 'session-2'), (e) => e.code === 'account_out');
  w.logins.setDefault({ tool: 'codex', chat: 'session-2', useAll: true });
  const next = w.logins.follow('codex', 'session-2');
  assert.deepEqual([next.account, next.from, next.allowed], [b, a, true]);
});

// ---- finding 6: one lock, staged sign-in, checked folders ----

test('another process sharing the lock keeps removal away, and a removal keeps launches away', async (t) => {
  let release;
  const w = world(t);
  const id = await w.add('codex', 'a@t.com');
  await w.logins.settled();
  const other = createLogins({ env: { PATH: process.env.PATH, FAKE_DIR: path.join(w.home, 'fake') }, home: w.home, dir: w.dir, resolveCli: (n) => ({ cmd: process.execPath, pre: [path.join(w.home, 'fake/cli.cjs'), n] }), inUse: () => new Promise((r) => (release = r)) });
  let open;
  const launch = w.logins.launch(id, (env) => new Promise((r) => (open = () => r(env))));
  await wait(() => open);
  await assert.rejects(other.remove(id, true), /running/);
  open();
  await launch;
  const removing = other.remove(id, true);
  await wait(() => release);
  let started = false;
  const late = assert.rejects(w.logins.launch(id, async (env) => (started = !!env)), /removed/);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(started, false);
  release(false);
  await removing;
  await late;
});

test('signing in again is swapped in only for the same identity; another one asks', async (t) => {
  const w = world(t);
  const id = await w.add('codex', 'a@t.com');
  await w.logins.settled();
  const first = w.folder(id);
  fs.mkdirSync(path.join(first, 'sessions'));
  fs.writeFileSync(path.join(first, 'sessions/kept.jsonl'), 'chat');
  const now = () => path.join(w.dir, 'logins', JSON.parse(fs.readFileSync(path.join(w.dir, 'logins.json'), 'utf8')).accounts[0].dir || `codex-${id}`);

  w.flag('refuse');
  await w.add('codex', 'a@t.com', { id });
  await w.logins.settled();
  assert.equal(now(), first);
  assert.ok(fs.existsSync(path.join(first, 'signed-in')));
  w.flag('refuse', false);

  await w.add('codex', 'a@t.com', { id });
  await w.logins.settled();
  const second = now();
  assert.notEqual(second, first);
  assert.equal(fs.readFileSync(path.join(second, 'sessions/kept.jsonl'), 'utf8'), 'chat');
  assert.ok(fs.existsSync(path.join(first, 'sessions/kept.jsonl')));
  assert.ok(!fs.existsSync(path.join(first, 'signed-in')));

  await w.add('codex', 'zed@other.com', { id });
  assert.equal(w.logins.status().pending.at(-1).state, 'confirm');
  assert.equal(now(), second);
  assert.equal(w.logins.list()[0].email, 'a…@t.com');
  await w.logins.confirm(id);
  assert.equal(w.logins.list()[0].email, 'zed…@other.com');
  assert.ok(fs.existsSync(path.join(second, 'sessions/kept.jsonl')));
});

/** An account with chats, ready to sign in again. */
async function withChats(w) {
  const id = await w.add('codex', 'a@t.com');
  await w.logins.settled();
  const first = w.folder(id);
  for (const [name, text] of [['sessions/2026/one.jsonl', 'one'], ['sessions/two.jsonl', 'two'], ['archived_sessions/old.jsonl', 'old']]) {
    fs.mkdirSync(path.dirname(path.join(first, name)), { recursive: true });
    fs.writeFileSync(path.join(first, name), text);
  }
  w.put('fake/email', 'a@t.com');
  return { id, first };
}
const current = (w) => JSON.parse(fs.readFileSync(path.join(w.dir, 'logins.json'), 'utf8')).accounts[0];
const where = (w) => path.join(w.dir, 'logins', current(w).dir || `codex-${current(w).id}`);
const chats = (folder) => ['sessions/2026/one.jsonl', 'sessions/two.jsonl', 'archived_sessions/old.jsonl'].map((n) => fs.readFileSync(path.join(folder, n), 'utf8'));
const others = (w, more) => createLogins({ env: { PATH: process.env.PATH, FAKE_DIR: path.join(w.home, 'fake'), CREW_METERS: 'off' }, home: w.home, dir: w.dir, resolveCli: (n) => ({ cmd: process.execPath, pre: [path.join(w.home, 'fake/cli.cjs'), n] }), inUse: async () => false, ...more });

test('a sign-in that already made its own history folder still gets every chat, and the old folder stays', async (t) => {
  let w;
  w = world(t, {
    step: (name) => {
      if (name !== 'locked') return;
      const staged = fs.readdirSync(path.join(w.dir, 'logins')).map((n) => path.join(w.dir, 'logins', n)).find((p) => /-[a-f0-9]{8}$/.test(p));
      fs.mkdirSync(path.join(staged, 'sessions/2026'), { recursive: true });
    },
  });
  const { id, first } = await withChats(w);
  await w.logins.add({ tool: 'codex', id });
  await w.logins.waitFor(id);
  await w.logins.settled();
  assert.notEqual(where(w), first);
  assert.deepEqual(chats(where(w)), ['one', 'two', 'old']);
  assert.deepEqual(chats(first), ['one', 'two', 'old']);
});

test('when a chat cannot be copied, nothing changes and no file is overwritten', async (t) => {
  let w;
  let staged;
  w = world(t, {
    step: (name) => {
      if (name !== 'locked') return;
      staged = fs.readdirSync(path.join(w.dir, 'logins')).map((n) => path.join(w.dir, 'logins', n)).find((p) => /-[a-f0-9]{8}$/.test(p));
      fs.mkdirSync(path.join(staged, 'sessions'), { recursive: true });
      fs.writeFileSync(path.join(staged, 'sessions/two.jsonl'), 'different');
    },
  });
  const { id, first } = await withChats(w);
  await w.logins.add({ tool: 'codex', id });
  await w.logins.waitFor(id);
  assert.equal(w.logins.status().pending.at(-1).state, 'failed');
  assert.match(w.logins.status().pending.at(-1).why, /nothing was changed/);
  assert.equal(where(w), first);
  assert.deepEqual(chats(first), ['one', 'two', 'old']);
});

for (const at of ['checked', 'locked', 'copy', 'copied', 'recorded']) {
  test(`cancel at "${at}" never loses a chat`, async (t) => {
    let w, id, answer;
    w = world(t, { step: async (name) => { if (name === at && id && !answer) answer = w.logins.cancel(id).then(() => 'cancelled', (e) => e.message); } });
    const made = await withChats(w);
    id = made.id;
    await w.logins.add({ tool: 'codex', id });
    await w.logins.waitFor(id);
    const said = await answer;
    await w.logins.settled();
    if (at === 'checked') {
      assert.equal(said, 'cancelled');
      assert.equal(where(w), made.first);
    } else {
      assert.match(said, /no longer be cancelled/);
      assert.notEqual(where(w), made.first);
    }
    assert.deepEqual(chats(where(w)), ['one', 'two', 'old']);
    assert.deepEqual(chats(made.first), ['one', 'two', 'old']);
    await w.logins.launch(id, async (env) => env);
  });

  test(`a crash at "${at}" leaves a usable account with every chat`, async (t) => {
    const w = world(t);
    const made = await withChats(w);
    const script = `
      import { createLogins } from ${JSON.stringify(new URL('../projects/logins.mjs', import.meta.url).href)};
      const fake = ${JSON.stringify(path.join(w.home, 'fake'))};
      const logins = createLogins({ env: { PATH: process.env.PATH, FAKE_DIR: fake, CREW_METERS: 'off' }, home: ${JSON.stringify(w.home)}, dir: ${JSON.stringify(w.dir)},
        resolveCli: (n) => ({ cmd: process.execPath, pre: [fake + '/cli.cjs', n] }), inUse: async () => false,
        step: (name) => { if (name === ${JSON.stringify(at)}) process.kill(process.pid, 'SIGKILL'); } });
      await logins.add({ tool: 'codex', id: ${JSON.stringify(made.id)} });
      await logins.waitFor(${JSON.stringify(made.id)});
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
    assert.equal(await new Promise((r) => child.once('close', (code, signal) => r(signal))), 'SIGKILL');
    const next = others(w);
    await next.launch(made.id, async (env) => assert.deepEqual(chats(env.CODEX_HOME), ['one', 'two', 'old']));
    assert.ok(fs.existsSync(path.join(where(w), 'signed-in')));
    assert.deepEqual(chats(made.first), ['one', 'two', 'old']);
    // And signing in again still works afterwards.
    await next.add({ tool: 'codex', id: made.id });
    await next.waitFor(made.id);
    await next.settled();
    assert.deepEqual(chats(where(w)), ['one', 'two', 'old']);
  });
}

test('full settings and hooks from an earlier build are cleared once', async (t) => {
  const w = world(t);
  const id = await w.add('codex', 'a@t.com');
  await w.logins.settled();
  const inside = w.folder(id);
  fs.rmSync(path.join(inside, '.crew-shared-2'));
  fs.writeFileSync(path.join(inside, 'config.toml'), '[mcp_servers.a]\nenv = { KEY = "s3cret" }\n');
  fs.writeFileSync(path.join(inside, 'hooks.json'), 's3cret');
  await w.logins.launch(id, async (env) => env);
  assert.equal(fs.readFileSync(path.join(inside, 'config.toml'), 'utf8'), 'model = "x"\n');
  assert.ok(!fs.existsSync(path.join(inside, 'hooks.json')));
});

test('a redirected folder or a tampered record is refused before logout or removal', async (t) => {
  const w = world(t);
  const id = await w.add('codex', 'a@t.com');
  await w.logins.settled();
  const real = w.folder(id);
  fs.renameSync(real, `${real}-moved`);
  w.put('outside/keep', 'mine');
  fs.symlinkSync(path.join(w.home, 'outside'), real);
  await assert.rejects(w.logins.remove(id, true), /not as Crew made it/);
  await assert.rejects(w.logins.launch(id, async (env) => env), /not as Crew made it/);
  assert.ok(!w.calls().some((c) => c.args[0] === 'logout'));
  fs.rmSync(real);
  fs.renameSync(`${real}-moved`, real);
  const file = path.join(w.dir, 'logins.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.accounts[0].dir = '../../outside';
  fs.writeFileSync(file, JSON.stringify(data));
  await assert.rejects(w.logins.remove(id, true), /not as Crew made it/);
  assert.equal(fs.readFileSync(path.join(w.home, 'outside/keep'), 'utf8'), 'mine');
});

test('cancel, refusal and timeout leave nothing behind, and only one sign-in waits at a time', async (t) => {
  const w = world(t, { timeoutMs: 1500 });
  w.put('fake/email', 'a@b.com');
  w.flag('hang');
  const id = await w.logins.add({ tool: 'codex', device: true });
  await wait(() => w.logins.status().pending[0]?.code);
  assert.deepEqual(w.logins.status().pending[0], { id, tool: 'codex', state: 'waiting', url: 'https://auth.openai.com/codex/device', code: 'ABCD-EF123' });
  await assert.rejects(w.logins.add({ tool: 'codex' }), /already waiting/);
  await w.logins.cancel(id);
  await wait(() => !fs.existsSync(w.folder(id)));
  assert.equal(w.logins.status().pending[0].state, 'cancelled');
  assert.equal(w.logins.status().pending[0].code, undefined);

  const slow = await w.logins.add({ tool: 'codex' });
  await wait(() => w.logins.status().pending.at(-1).state === 'timed_out');
  await wait(() => !fs.existsSync(w.folder(slow)));

  w.flag('hang', false);
  w.flag('refuse');
  const no = await w.add('codex');
  assert.equal(w.logins.status().pending.at(-1).state, 'failed');
  await wait(() => !fs.existsSync(w.folder(no)));
  assert.deepEqual(w.logins.list(), []);
  assert.equal(fs.readFileSync(path.join(w.home, '.codex/sessions/one.jsonl'), 'utf8'), 'a chat');
});

test('auto takes the soonest reset with room, stops at 95, and a fixed account wins', async (t) => {
  const w = world(t);
  const [a, b, c] = [await w.add('codex', 'a@t.com'), await w.add('codex', 'b@t.com'), await w.add('codex', 'c@t.com')];
  const soon = Date.now() + 3600_000;
  w.limit(a, 20, soon + 7200_000);
  w.limit(b, 40, soon);
  w.limit(c, 96, soon - 60_000);
  w.logins.list();
  await w.logins.settled();
  assert.deepEqual(w.logins.list().map((x) => x.state), ['ok', 'ok', 'out']);
  assert.equal(w.logins.pick('codex'), b);
  w.logins.setDefault({ tool: 'codex', account: a, project: 'p1' });
  assert.equal(w.logins.pick('codex', { project: 'p1' }), a);
  w.logins.setDefault({ tool: 'codex', account: c, chat: 's1' });
  assert.throws(() => w.logins.pick('codex', { chat: 's1' }), (e) => e.code === 'account_out' && /until \d\d:\d\d/.test(e.message));
  assert.equal(w.logins.pick('claude'), undefined);
});

test('two accounts run at once, each with its own folder and no key from the environment', async (t) => {
  const w = world(t);
  const ids = [await w.add('codex', 'a@t.com'), await w.add('codex', 'b@t.com')];
  let open;
  const gate = new Promise((r) => (open = r));
  const seen = [];
  const runs = ids.map((id) => w.logins.launch(id, async (env) => (seen.push(env), gate)));
  await assert.rejects(w.logins.remove(ids[0], true), /running/);
  open();
  await Promise.all(runs);
  assert.deepEqual(seen.map((e) => e.CODEX_HOME), ids.map((id) => w.folder(id)));
  assert.ok('OPENAI_API_KEY' in seen[0] && seen[0].OPENAI_API_KEY === undefined);
  await assert.rejects(w.logins.launch(ids[0], async () => {}), /cannot be given an account/);
});

test('remove needs a yes, signs out with the tool and never takes the owner’s files along', async (t) => {
  const w = world(t);
  const id = await w.add('claude', 'a@t.com');
  w.logins.setDefault({ tool: 'claude', account: id });
  await w.logins.settled();
  await assert.rejects(w.logins.remove(id), /Confirm/);
  await w.logins.remove(id, true);
  assert.ok(!fs.existsSync(w.folder(id, 'claude')));
  assert.ok(w.calls().some((c) => c.args.join(' ') === 'auth logout'));
  assert.equal(fs.readFileSync(path.join(w.home, '.claude/projects/p/s.jsonl'), 'utf8'), 'a chat');
  assert.equal(fs.readFileSync(path.join(w.home, '.claude/CLAUDE.md'), 'utf8'), 'rules');
  assert.equal(w.logins.status().defaults.claude, id);
  assert.throws(() => w.logins.pick('claude'), /was removed/);
});

test('a running process with the folder in its environment is seen', { skip: process.platform === 'win32' }, async () => {
  const dir = path.join(os.tmpdir(), `crew-busy-${process.pid}`);
  const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { env: { CODEX_HOME: dir }, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => child.stdout.once('data', r));
  assert.equal(await folderInUse(dir), true);
  child.kill();
  assert.equal(await folderInUse(`${dir}-none`), false);
});

scenario('a start takes one of Crew’s own accounts through the environment, not Orca', async (w, c) => {
  const id = 'a-00000000000000aa';
  const dir = c.mac.options.dir;
  fs.mkdirSync(path.join(dir, 'logins', `codex-${id}`), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'logins.json'), JSON.stringify({ accounts: [{ id, tool: 'codex', name: 'Team Berlin' }] }));
  w.flag('orca-on');
  const routes = c.projects.routes({ json: async (body) => body });
  assert.equal((await routes['GET /v1/logins']()).accounts[0].label, 'Team Berlin');
  const set = await routes['POST /v1/logins']({ do: 'default', tool: 'codex', account: id });
  assert.equal(set.defaults.codex, id);
  const job = await c.done(c.projects.start({ id: await c.projectId(), place: 'mac', harness: 'codex', task: 'test', requestId: 'own-account' }));
  assert.equal(job.state, 'done', job.error);
  assert.equal(w.calls('codex').find((x) => x.args[0] === 'exec').codexHome, path.join(dir, 'logins', `codex-${id}`));
  assert.ok(!w.calls('orca').some((x) => x.args[1] === 'launch' || x.args[1] === 'select'));
  await c.projects.withAccount(id, async (env) => assert.equal(env.CODEX_HOME, path.join(dir, 'logins', `codex-${id}`)));
  assert.ok(!(await routes['GET /v1/accounts']()).accounts.some((a) => a.tool !== 'codex'));
});

scenario('a follow-up goes to the account the session was started with', async (w, c) => {
  const id = 'a-00000000000000aa';
  const dir = c.mac.options.dir;
  fs.mkdirSync(path.join(dir, 'logins', `codex-${id}`), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'logins.json'), JSON.stringify({ accounts: [{ id, tool: 'codex' }], sessions: { 'session-own': { account: id } } }));
  assert.equal(await c.projects.accountOf({ sessionId: 'session-own', tool: 'Codex' }), id);
  assert.equal(await c.projects.send({ sessionId: 'session-own', tool: 'Codex', cwd: c.mac.repo, text: 'more' }), true);
  assert.equal(w.calls('codex').find((x) => x.args[1] === 'resume').codexHome, path.join(dir, 'logins', `codex-${id}`));
  assert.equal(await c.projects.send({ sessionId: 'session-normal', tool: 'Codex', cwd: c.mac.repo, text: 'more' }), false);
});

test('out of credits: own state even with free windows, never picked, re-checked after 1 hour or refresh; limits stay limits', async (t) => {
  let clock = 1_000_000_000;
  let creditMap = new Map();
  let probed = [];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-logins-cred-'));
  const dir = path.join(home, '.config', 'crew');
  const fake = path.join(home, 'fake');
  fs.mkdirSync(fake, { recursive: true });
  fs.writeFileSync(path.join(fake, 'cli.cjs'), FAKE);
  const env = { PATH: process.env.PATH, FAKE_DIR: fake };
  const resolveCli = (name) => ({ cmd: process.execPath, pre: [path.join(fake, 'cli.cjs'), name] });
  const meters = ({ env: probeEnv }) => {
    const id = path.basename(probeEnv.CODEX_HOME || probeEnv.CLAUDE_CONFIG_DIR || '').replace(/^(codex|claude)-/, '');
    const read = async () => {
      probed.push(id);
      const mode = creditMap.get(id);
      if (mode === 'credits') return { windows: [{ name: '5h', used: 10, resetsAt: clock + 3600_000 }], refused: 'Out of credits.', outOfCredits: true };
      if (mode === 'limit') return { windows: [{ name: '5h', used: 100, resetsAt: clock + 3600_000 }], refused: 'The limit is used up.' };
      return { windows: [{ name: '5h', used: 10, resetsAt: clock + 3600_000 }], refused: null };
    };
    return { codex: { every: 300_000, read }, claude: { every: 600_000, read } };
  };
  const logins = createLogins({ env, home, dir, resolveCli, inUse: async () => false, now: () => clock, meters });
  t.after(async () => {
    await logins.settled();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const add = async (tool, email) => {
    fs.writeFileSync(path.join(fake, 'email'), email);
    const id = await logins.add({ tool });
    await logins.waitFor(id);
    return id;
  };
  const [a, b, c] = [await add('codex', 'a@t.com'), await add('codex', 'b@t.com'), await add('claude', 'c@t.com')];
  creditMap.set(a, 'credits');
  creditMap.set(c, 'limit');
  logins.list();
  await logins.settled();
  const rows = logins.status().accounts;
  assert.equal(rows.find((x) => x.id === a).state, 'out of credits');
  assert.equal(rows.find((x) => x.id === a).windows[0].used, 10); // windows look free, yet state is out of credits
  assert.equal(rows.find((x) => x.id === b).state, 'ok');
  assert.equal(rows.find((x) => x.id === c).state, 'out'); // limit with reset time stays a limit
  assert.ok(rows.find((x) => x.id === c).resumeAt > clock);

  // Never picked for a chat, fixed or auto
  assert.equal(logins.pick('codex'), b);
  logins.setDefault({ tool: 'codex', account: a, chat: 's-cred' });
  assert.throws(() => logins.pick('codex', { chat: 's-cred' }), (e) => e.code === 'account_out_of_credits');

  // Even if credits are restored and 30 min pass, it is NOT re-checked before 1 hour
  creditMap.set(a, 'ok');
  probed = [];
  clock += 30 * 60_000;
  logins.list();
  await logins.settled();
  assert.ok(!probed.includes(a) && probed.includes(b));
  assert.equal(logins.list().find((x) => x.id === a).state, 'out of credits');

  // Owner presses refresh -> re-checked immediately and becomes ok
  await logins.refresh(true);
  assert.equal(logins.list().find((x) => x.id === a).state, 'ok');

  // Marked directly from a failed run (even with free windows), then waits 1 hour before auto re-check
  logins.markOutOfCredits(a);
  assert.equal(logins.list().find((x) => x.id === a).state, 'out of credits');
  assert.equal(logins.pick('codex'), b);
  clock += 60 * 60_000;
  logins.list();
  await logins.settled();
  assert.equal(logins.list().find((x) => x.id === a).state, 'ok');
});

test('a full window with a reset time says when it is back, even when the tool says out of credits', async (t) => {
  let clock = 1_000_000_000;
  const modes = new Map();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-logins-reset-'));
  const dir = path.join(home, '.config', 'crew');
  const fake = path.join(home, 'fake');
  fs.mkdirSync(fake, { recursive: true });
  fs.writeFileSync(path.join(fake, 'cli.cjs'), FAKE);
  const env = { PATH: process.env.PATH, FAKE_DIR: fake };
  const resolveCli = (name) => ({ cmd: process.execPath, pre: [path.join(fake, 'cli.cjs'), name] });
  const refused = 'Your workspace is out of credits.';
  const meters = ({ env: probeEnv }) => {
    const id = path.basename(probeEnv.CODEX_HOME || probeEnv.CLAUDE_CONFIG_DIR || '').replace(/^(codex|claude)-/, '');
    const read = async () => {
      const mode = modes.get(id);
      if (mode === 'reset') return { windows: [{ name: '5h', used: 100, resetsAt: clock + 3600_000 }], refused, outOfCredits: true };
      if (mode === 'no-reset') return { windows: [{ name: '5h', used: 100 }], refused, outOfCredits: true };
      return { windows: [{ name: '5h', used: 10, resetsAt: clock + 3600_000 }], refused: null };
    };
    return { codex: { every: 300_000, read }, claude: { every: 600_000, read } };
  };
  const logins = createLogins({ env, home, dir, resolveCli, inUse: async () => false, now: () => clock, meters });
  t.after(async () => {
    await logins.settled();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const add = async (email) => {
    fs.writeFileSync(path.join(fake, 'email'), email);
    const id = await logins.add({ tool: 'codex' });
    await logins.waitFor(id);
    return id;
  };
  const [a, b, c] = [await add('a@t.com'), await add('b@t.com'), await add('c@t.com')];
  modes.set(a, 'reset');
  modes.set(c, 'no-reset');
  logins.list();
  await logins.settled();
  const row = (id) => logins.list().find((x) => x.id === id);

  // Full and resets at a time: back at that time, not out of credits, and it is waited for
  assert.equal(row(a).state, 'out');
  assert.equal(row(a).why, undefined);
  assert.equal(row(a).resumeAt, clock + 3600_000);
  logins.setDefault({ tool: 'codex', account: a, chat: 's-reset' });
  assert.throws(() => logins.pick('codex', { chat: 's-reset' }), (e) => e.code === 'account_out');
  assert.equal(logins.pick('codex'), b);

  // Full but no reset time: that is out of credits
  assert.equal(row(c).state, 'out of credits');
  assert.equal(row(c).why, 'Out of credits.');
});

