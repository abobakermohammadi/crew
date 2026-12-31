import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { world } from './helpers.mjs';
import { ALLOWED_LICENSES, BLOCKED_SKILLS, SKILLS_CATALOG, SKILL_LINKS } from '../skills-catalog.mjs';
import { createSkills } from '../skills.mjs';
import { isPairedPhoneRoute } from '../telegram-session.mjs';

const sha256 = (text) => crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

async function fakeGitHub(routes) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const val = routes[req.url];
    if (!val) {
      res.writeHead(404);
      return res.end('not found');
    }
    if (typeof val === 'function') return val(req, res);
    if (val.redirect) {
      res.writeHead(302, { Location: val.redirect });
      return res.end();
    }
    res.writeHead(val.status ?? 200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(val.body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    hits,
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))),
  };
}

function makeCatalogEntry({ id = 'demo-skill', files, license = 'MIT', repo = 'example/skills', commit = 'a'.repeat(40), skillPath = `skills/${id}` }) {
  return {
    id,
    name: id,
    title: 'Demo skill',
    summary: 'A helpful skill.',
    author: 'Tester',
    license,
    repository: repo,
    commit,
    path: skillPath,
    files: Object.entries(files).map(([p, body]) => ({ path: p, sha256: sha256(body), size: Buffer.byteLength(body) })),
  };
}

test('catalog has ~10 permissive skills, excludes Anthropic office skills, and matches ref-skills when present', () => {
  assert.ok(SKILLS_CATALOG.length >= 8 && SKILLS_CATALOG.length <= 12);
  for (const s of SKILLS_CATALOG) {
    assert.ok(ALLOWED_LICENSES.has(s.license), `unexpected license ${s.license} for ${s.id}`);
    assert.ok(!BLOCKED_SKILLS.has(s.id), `blocked skill ${s.id} in catalog`);
    assert.match(s.commit, /^[0-9a-f]{40}$/);
    assert.ok(s.files.length >= 1);
  }
  assert.deepEqual(SKILL_LINKS.map((l) => l.id).sort(), ['docx', 'pdf', 'pptx', 'xlsx']);

  const refRoot = path.resolve(import.meta.dirname, '..', '..', '..', 'ref-skills');
  if (!fs.existsSync(refRoot)) return;
  const repoDir = {
    'obra/superpowers': 'obra-superpowers',
    'anthropics/skills': 'anthropics-skills',
    'openai/skills': 'openai-skills',
    'vercel-labs/agent-browser': 'vercel-labs-agent-browser',
  };
  for (const s of SKILLS_CATALOG) {
    const dir = path.join(refRoot, repoDir[s.repository]);
    assert.equal(fs.readFileSync(path.join(dir, 'COMMIT.txt'), 'utf8').trim(), s.commit);
    for (const f of s.files) {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, s.path, f.path))).digest('hex');
      assert.equal(actual, f.sha256, `checksum mismatch for ${s.id}/${f.path}`);
    }
  }
});

test('fake GitHub: preview, add to chosen tools only, list per tool, and remove only unchanged Crew skills', async (t) => {
  const skillText = '---\nname: writing-plans\ndescription: Plan before coding\n---\n# Writing plans\nStep 1.';
  const entry = makeCatalogEntry({ id: 'writing-plans', files: { 'SKILL.md': skillText } });
  const gh = await fakeGitHub({
    [`/example/skills/${entry.commit}/skills/writing-plans/SKILL.md`]: { body: skillText },
  });
  t.after(() => gh.close());

  const w = await world({ brain: false, orca: false, extra: { skills: { catalog: [entry], rawBase: gh.base } } });
  t.after(() => w.close());

  // Existing user skill in Codex is listed, not added by Crew, and cannot be removed.
  fs.mkdirSync(path.join(w.home, '.codex', 'skills', 'mine'), { recursive: true });
  fs.writeFileSync(path.join(w.home, '.codex', 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: My own skill\n---\nHello');

  const initial = await w.call('GET', '/v1/skills');
  assert.equal(initial.status, 200);
  const codexBefore = initial.body.tools.find((x) => x.id === 'codex');
  assert.equal(codexBefore.skills.length, 1);
  assert.equal(codexBefore.skills[0].name, 'mine');
  assert.equal(codexBefore.skills[0].addedByCrew, false);
  assert.equal(codexBefore.skills[0].removable, false);

  const cantRemoveMine = await w.call('POST', '/v1/skills', { body: { action: 'remove', id: 'mine', tool: 'codex' } });
  assert.equal(cantRemoveMine.status, 403);
  assert.ok(fs.existsSync(path.join(w.home, '.codex', 'skills', 'mine', 'SKILL.md')));

  // Preview downloads at pinned commit and returns full text and destinations.
  const prev = await w.call('GET', '/v1/skills/preview?id=writing-plans');
  assert.equal(prev.status, 200);
  assert.equal(prev.body.files[0].text, skillText);
  assert.equal(prev.body.destinations.length, 4);

  // Add to Claude and OpenCode only (not Codex or Antigravity).
  const shown = prev.body.files.map((f) => ({ path: f.path, sha256: f.sha256 }));
  const added = await w.call('POST', '/v1/skills', { body: { action: 'add', id: 'writing-plans', tools: ['claude', 'opencode'], shown } });
  assert.equal(added.status, 200);

  const claudeFile = path.join(w.home, '.claude', 'skills', 'writing-plans', 'SKILL.md');
  const opencodeFile = path.join(w.home, '.agents', 'skills', 'writing-plans', 'SKILL.md');
  assert.equal(fs.readFileSync(claudeFile, 'utf8'), skillText);
  assert.equal(fs.readFileSync(opencodeFile, 'utf8'), skillText);
  assert.equal(fs.statSync(claudeFile).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(w.home, '.codex', 'skills', 'writing-plans')), false);
  assert.equal(fs.existsSync(path.join(w.home, '.gemini', 'skills', 'writing-plans')), false);

  // Remove Claude copy (unchanged) succeeds; OpenCode copy stays.
  const removed = await w.call('POST', '/v1/skills', { body: { action: 'remove', id: 'writing-plans', tool: 'claude' } });
  assert.equal(removed.status, 200);
  assert.equal(fs.existsSync(path.join(w.home, '.claude', 'skills', 'writing-plans')), false);
  assert.equal(fs.existsSync(opencodeFile), true);

  // Modify OpenCode copy -> remove must refuse!
  fs.writeFileSync(opencodeFile, skillText + '\nmodified!');
  const refuseModified = await w.call('POST', '/v1/skills', { body: { action: 'remove', id: 'writing-plans', tool: 'opencode' } });
  assert.equal(refuseModified.status, 409);
  assert.equal(fs.existsSync(opencodeFile), true);
});

test('fake GitHub: refuses wrong sum and changed file between preview and add', async (t) => {
  const realText = '# Skill\nGood';
  const entry = makeCatalogEntry({ id: 'bad-sum', files: { 'SKILL.md': realText } });
  let served = 'tampered!';
  const gh = await fakeGitHub({
    [`/example/skills/${entry.commit}/skills/bad-sum/SKILL.md`]: (req, res) => {
      res.writeHead(200);
      res.end(served);
    },
  });
  t.after(() => gh.close());

  const w = await world({ brain: false, orca: false, extra: { skills: { catalog: [entry], rawBase: gh.base } } });
  t.after(() => w.close());

  // Wrong sum during preview & add
  const prevBad = await w.call('GET', '/v1/skills/preview?id=bad-sum');
  assert.equal(prevBad.status, 400);
  const addBad = await w.call('POST', '/v1/skills', {
    body: { action: 'add', id: 'bad-sum', tools: ['claude'], shown: [{ path: 'SKILL.md', sha256: sha256(realText) }] },
  });
  assert.equal(addBad.status, 400);
  assert.equal(fs.existsSync(path.join(w.home, '.claude', 'skills', 'bad-sum')), false);

  // Changed file (shown hash doesn't match downloaded verified file)
  served = realText;
  const addStale = await w.call('POST', '/v1/skills', {
    body: { action: 'add', id: 'bad-sum', tools: ['claude'], shown: [{ path: 'SKILL.md', sha256: sha256('older text') }] },
  });
  assert.equal(addStale.status, 400);
  assert.equal(fs.existsSync(path.join(w.home, '.claude', 'skills', 'bad-sum')), false);
});

test('fake GitHub: refuses scripts that are not shown', async (t) => {
  const md = '# Skill\nUses helper';
  const script = '#!/bin/sh\necho hi\n';
  const entry = makeCatalogEntry({
    id: 'with-script',
    files: { 'SKILL.md': md, 'scripts/run.sh': script },
  });
  const gh = await fakeGitHub({
    [`/example/skills/${entry.commit}/skills/with-script/SKILL.md`]: { body: md },
    [`/example/skills/${entry.commit}/skills/with-script/scripts/run.sh`]: { body: script },
  });
  t.after(() => gh.close());

  const w = await world({ brain: false, orca: false, extra: { skills: { catalog: [entry], rawBase: gh.base } } });
  t.after(() => w.close());

  // Only SKILL.md shown -> script refused!
  const res1 = await w.call('POST', '/v1/skills', {
    body: { action: 'add', id: 'with-script', tools: ['claude'], shown: [{ path: 'SKILL.md', sha256: sha256(md) }] },
  });
  assert.equal(res1.status, 400);
  assert.match(res1.body.error, /script/i);
  assert.equal(fs.existsSync(path.join(w.home, '.claude', 'skills', 'with-script')), false);

  // Path-only string for script without sha256 -> still refused!
  const res2 = await w.call('POST', '/v1/skills', {
    body: { action: 'add', id: 'with-script', tools: ['claude'], shown: ['SKILL.md', 'scripts/run.sh'] },
  });
  assert.equal(res2.status, 400);
  assert.equal(fs.existsSync(path.join(w.home, '.claude', 'skills', 'with-script')), false);
});

test('refuses path tricks (.., symlinks, redirects) and never overwrites an existing skill', async (t) => {
  const text = '# Safe\nHello';
  const good = makeCatalogEntry({ id: 'safe-skill', files: { 'SKILL.md': text } });
  const dotdot = makeCatalogEntry({ id: 'dotdot', files: { '../escape.md': text } });
  const redirectEntry = makeCatalogEntry({ id: 'redir', files: { 'SKILL.md': text } });
  const gh = await fakeGitHub({
    [`/example/skills/${good.commit}/skills/safe-skill/SKILL.md`]: { body: text },
    [`/example/skills/${redirectEntry.commit}/skills/redir/SKILL.md`]: { redirect: 'http://127.0.0.1:9/evil' },
  });
  t.after(() => gh.close());

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-skills-sec-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home');
  const dir = path.join(tmp, 'cfg');
  const outside = path.join(tmp, 'outside');
  fs.mkdirSync(home);
  fs.mkdirSync(dir);
  fs.mkdirSync(outside);

  const svc = createSkills({ home, dir, catalog: [good, dotdot, redirectEntry], rawBase: gh.base });
  const shownGood = [{ path: 'SKILL.md', sha256: sha256(text) }];

  // Path traversal in catalog file path
  await assert.rejects(() => svc.preview('dotdot'), { status: 400 });
  await assert.rejects(() => svc.add({ id: 'dotdot', tools: ['claude'], shown: [{ path: '../escape.md', sha256: sha256(text) }] }), { status: 400 });

  // Redirect refused
  await assert.rejects(() => svc.preview('redir'), { status: 502 });

  // Symlink at ~/.claude/skills pointing outside home
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.symlinkSync(outside, path.join(home, '.claude', 'skills'));
  await assert.rejects(() => svc.add({ id: 'safe-skill', tools: ['claude'], shown: shownGood }), { status: 400 });
  assert.equal(fs.existsSync(path.join(outside, 'safe-skill')), false);
  fs.unlinkSync(path.join(home, '.claude', 'skills'));

  // Dangling symlink at target skill path -> never overwritten!
  fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'nonexistent'), path.join(home, '.claude', 'skills', 'safe-skill'));
  await assert.rejects(() => svc.add({ id: 'safe-skill', tools: ['claude'], shown: shownGood }), { status: 409 });
  fs.unlinkSync(path.join(home, '.claude', 'skills', 'safe-skill'));

  // Existing skill folder -> never overwritten!
  fs.mkdirSync(path.join(home, '.claude', 'skills', 'safe-skill'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'skills', 'safe-skill', 'SKILL.md'), 'ORIGINAL');
  await assert.rejects(() => svc.add({ id: 'safe-skill', tools: ['claude'], shown: shownGood }), { status: 409 });
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'safe-skill', 'SKILL.md'), 'utf8'), 'ORIGINAL');

  // Install into codex, then inject a symlink inside it -> remove refuses!
  await svc.add({ id: 'safe-skill', tools: ['codex'], shown: shownGood });
  const codexSkill = path.join(home, '.codex', 'skills', 'safe-skill');
  // Add cleanly first if not present:
  assert.ok(fs.existsSync(path.join(codexSkill, 'SKILL.md')));
  fs.symlinkSync(outside, path.join(codexSkill, 'leak'));
  assert.throws(() => svc.remove({ id: 'safe-skill', tool: 'codex' }), { status: 409 });
  assert.ok(fs.existsSync(path.join(codexSkill, 'SKILL.md')));
});

test('owner app only: rejects missing token, browser Origin, proxy headers, Telegram sessions, and agents', async (t) => {
  const BOT = '123456:TEST_TOKEN';
  const OWNER = '999';
  const w = await world({
    brain: false,
    orca: false,
    extra: {
      telegram: { token: BOT, ownerId: OWNER },
    },
  });
  t.after(() => w.close());

  assert.equal(isPairedPhoneRoute('GET', '/v1/skills'), false);
  assert.equal(isPairedPhoneRoute('GET', '/v1/skills/preview'), false);
  assert.equal(isPairedPhoneRoute('POST', '/v1/skills'), false);

  assert.equal((await w.call('GET', '/v1/skills', { token: null })).status, 401);
  assert.equal((await w.call('GET', '/v1/skills', { headers: { Origin: 'https://example.com' } })).status, 403);
  assert.equal((await w.call('GET', '/v1/skills', { headers: { 'x-forwarded-for': '10.0.0.5' } })).status, 403);
  assert.equal((await w.call('POST', '/v1/skills', { headers: { 'tailscale-user-login': 'owner@ts.net' }, body: { action: 'add' } })).status, 403);

  // Agents cannot reach /v1/skills with agent token
  assert.equal((await w.call('GET', '/v1/skills', { token: w.app.config.agentToken })).status, 401);

  // Telegram mini-app session cannot reach /v1/skills
  const authDate = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams({ auth_date: String(authDate), user: JSON.stringify({ id: Number(OWNER), first_name: 'Owner' }) });
  const checkStr = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(checkStr).digest('hex'));
  const ex = await w.call('POST', '/v1/telegram/session', { token: null, body: { initData: params.toString() } });
  assert.equal(ex.status, 200);
  const tgHeaders = { 'x-crew-tg-session': ex.body.session };
  assert.equal((await w.call('GET', '/v1/skills', { token: null, headers: tgHeaders })).status, 403);
  assert.equal((await w.call('POST', '/v1/skills', { token: null, headers: tgHeaders, body: { action: 'add' } })).status, 403);
});
