import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStruggles } from '../struggles.mjs';
import { world } from './helpers.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-struggles-'));
const day = 24 * 3600_000;
const at = (ms) => ({ now: () => ms });

test('a count is stored without private fields, once per day, and the vocabulary is fixed', () => {
  const dir = tmp();
  const s = createStruggles({ dir, now: () => 1000 });
  const secret = { kind: 'run', where: 'chat', code: 'run_failed', tool: 'codex', prompt: 'my private prompt', path: '/Users/me/x', cwd: '/tmp', chat: 'text', title: 'Secret project' };
  assert.equal(s.note(secret), true);
  assert.equal(s.note(secret), true);
  assert.equal(s.note({ ...secret, code: 'made_up' }), null);
  assert.equal(s.note({ ...secret, tool: 'madeup' }), null);
  assert.equal(s.note({ ...secret, kind: 'hack' }), null);
  assert.equal(s.note({ ...secret, where: 'hack' }), null);
  const raw = fs.readFileSync(path.join(dir, 'struggles.json'), 'utf8');
  assert.equal(raw.includes('private prompt'), false);
  assert.equal(raw.includes('/Users/me'), false);
  assert.equal(raw.includes('Secret project'), false);
  assert.equal(raw.includes('prompt') || raw.includes('cwd'), false);
  assert.deepEqual(JSON.parse(raw).entries[0].count, 2);
  assert.equal(s.count(), 2);
  assert.equal(s.note({ ...secret, day: '1999-01-01', count: 99 }), true, 'extra fields are dropped');
  assert.equal(s.count(), 3, 'same day, same kind/place/code/tool');
  s.note({ ...secret, tool: 'claude' });
  assert.equal(s.count(), 4, 'another tool is another line');
  assert.equal(s.note({ kind: 'request', where: 'request', code: 'server_error' }), true);
  assert.equal(s.count(), 5);
  assert.equal(s.note({ ...secret, where: 'room' }), true);
  assert.equal(s.count(), 6, 'another place is another line');
});

test('free text is masked: mail, links, paths, control chars and secret tokens; length capped', () => {
  const dir = tmp();
  const s = createStruggles({ dir, now: () => 1000 });
  const id = s.add({ text: 'mail me at a.b@example.com or https://x.test/secret and /Users/me/Private/file.txt\nline two sk-1234567890abcdefghijklmnopqrstuvwxyz' });
  assert.ok(id);
  const saved = fs.readFileSync(path.join(dir, 'struggles.json'), 'utf8');
  for (const bad of ['a.b@example.com', 'x.test/secret', '/Users/me', 'Private', 'sk-1234567890']) assert.equal(saved.includes(bad), false, bad);
  for (const good of ['[email]', '[link]', '[path]']) assert.ok(saved.includes(good), good);
  const words = s.view().lines.find((l) => l.id === id).text;
  assert.equal(words.includes('\n'), false);
  assert.ok(words.length <= 500);
  assert.equal(s.add({ text: '   ' }), null);
  assert.equal(s.add({}), null);
  assert.ok(s.add({ text: 'x'.repeat(2000) }).startsWith('w:'));
  const saved2 = JSON.parse(fs.readFileSync(path.join(dir, 'struggles.json'), 'utf8'));
  assert.equal(saved2.entries.find((e) => e.kind === 'words' && e.text.length === 500).text.length, 500);
  const al = s.addAgent({ text: 'y'.repeat(400) });
  assert.ok(al.startsWith('a:'));
  const saved3 = JSON.parse(fs.readFileSync(path.join(dir, 'struggles.json'), 'utf8'));
  assert.equal(saved3.entries.find((e) => e.id === al).text.length, 200);
  assert.equal(s.addAgent({ text: '  ' }), null);
  s.addAgent({ text: 'the sign-in window was closed by me' });
  const agentLine = s.report().lines.find((l) => l.text.includes('sign-in window'));
  assert.equal(agentLine.text, 'said by an agent: the sign-in window was closed by me');
  assert.equal(s.report().lines.filter((l) => l.text.startsWith('said by an agent: ')).length, 2);
});

test('file is 0600 and folder created by it is private', () => {
  const dir = path.join(tmp(), 'cfg');
  const s = createStruggles({ dir, now: () => 1000 });
  s.add({ text: 'one thing' });
  assert.equal(fs.statSync(path.join(dir, 'struggles.json')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test('at most 500 entries are kept, newest first, and nothing older than 60 days', () => {
  const dir = tmp();
  let clock = 1000 * day;
  const s = createStruggles({ dir, ...at(clock) });
  for (let i = 0; i < 510; i++) s.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'claude', when: i });
  // same-day notes collapse; use words for many entries
  for (let i = 0; i < 505; i++) s.add({ text: `note ${i}` });
  assert.equal(s.count(), 500);
  const kept = s._data().entries;
  assert.equal(kept.some((e) => e.text === 'note 0'), false);
  assert.ok(kept.some((e) => e.text === 'note 504'));
  const old = JSON.parse(fs.readFileSync(path.join(dir, 'struggles.json'), 'utf8'));
  const fresh = old.entries.map((e) => ({ ...e, at: clock + 2 * day }));
  const stale = { kind: 'run', where: 'chat', code: 'run_failed', tool: 'claude', day: '2000-01-01', count: 1, firstAt: 1, lastAt: 1 };
  const words = { id: 'w:old', kind: 'words', text: 'old', at: 1 };
  fs.writeFileSync(path.join(dir, 'struggles.json'), JSON.stringify({ entries: [stale, words, ...fresh], settledAt: 0 }));
  const s2 = createStruggles({ dir, ...at(clock + 61 * day) });
  const names = s2._data().entries;
  assert.equal(names.some((e) => e.id === 'w:old'), false);
  assert.equal(names.some((e) => e.day === '2000-01-01'), false);
  assert.equal(names.length, 500);
  assert.equal(names.some((e) => e.text === 'note 0'), false, 'a fresh entry older than the newest 500 is dropped');
  // equal counts on different days are summed in the report
  const file = path.join(tmp(), 'x.json');
  const d3 = createStruggles({ dir: path.dirname(file), file, now: () => 1000 * day });
  d3.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'codex' });
  const d4 = createStruggles({ dir: path.dirname(file), file, now: () => 1000 * day + 2 * day });
  d4.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'codex' });
  const d5 = createStruggles({ dir: path.dirname(file), file, now: () => 1000 * day + 4 * day });
  d5.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'codex' });
  assert.match(d5.report().text, /^3x Codex: chat run failed$/m);
});

test('a removed count removes all matching days and words only their own line', () => {
  const dir = tmp();
  let clock = 1000 * day;
  const s = createStruggles({ dir, ...at(clock) });
  s.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'codex' });
  clock += day;
  const s2 = createStruggles({ dir, ...at(clock) });
  s2.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'codex' });
  s2.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'claude' });
  const w1 = s2.add({ text: 'first words' });
  const w2 = s2.add({ text: 'second words' });
  const counted = s2.report().lines.find((l) => l.text.endsWith('Codex: chat run failed'));
  assert.equal(s2.remove(counted.id), true);
  assert.equal(s2.report().lines.some((l) => l.text.includes('Codex')), false);
  assert.equal(s2.remove(w1), true);
  assert.equal(s2.remove(w1), false);
  assert.equal(s2.report().lines.some((l) => l.text === 'first words'), false);
  assert.equal(s2.report().lines.some((l) => l.text === 'second words'), true);
  assert.equal(s2.remove(counted.id), false);
  assert.ok(w2);
});

test('report has the fixed header, counted lines, own words and agent notes; weekly is singular/plural and quiet after Later', () => {
  const dir = tmp();
  let clock = Date.UTC(2026, 11, 30, 10);
  const s = createStruggles({ dir, now: () => clock, system: 'macOS 26.1', version: '0.9' });
  assert.equal(s.weekly().show, false);
  assert.equal(s.report().text, 'Crew 0.9\nmacOS 26.1\n30 Dec 2026');
  s.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'codex' });
  assert.equal(s.weekly().show, true, 'no later, entries this week: show');
  assert.equal(s.weekly().text, '1 thing went wrong this week. Send them?');
  s.note({ kind: 'run', where: 'chat', code: 'limit', tool: 'codex' });
  assert.equal(s.weekly().text, '2 things went wrong this week. Send them?');
  s.later();
  assert.equal(s.weekly().show, false, 'Later hides it');
  clock += 2 * day;
  s.add({ text: 'my own words here' });
  assert.equal(s.weekly().show, false, 'still hidden within seven days');
  clock += 5 * day;
  assert.equal(s.weekly().show, true, 'seven days later new words bring the line back');
  s.note({ kind: 'signin', where: 'signin', code: 'signin_failed', tool: 'claude' });
  const r = s.report();
  assert.equal(r.header, 'Crew 0.9\nmacOS 26.1\n30 Dec 2026 to 6 Jan 2027');
  assert.deepEqual(r.text.split('\n'), [
    'Crew 0.9', 'macOS 26.1', '30 Dec 2026 to 6 Jan 2027',
    '1x Claude Code: sign-in failed',
    '1x Codex: chat run failed',
    '1x Codex: usage limit reached',
    'my own words here',
  ]);
  s.clear();
  assert.equal(s.count(), 0);
  assert.equal(s.report().text, 'Crew 0.9\nmacOS 26.1\n6 Jan 2027');
  s.note({ kind: 'run', where: 'chat', code: 'run_failed', tool: 'codex' });
  s.sent();
  assert.equal(s.count(), 0, 'sent clears the list');
  assert.equal(s.weekly().show, false, 'nothing left to show');
});

test('a crash marker on start counts one restart and is cleared by close', () => {
  const dir = tmp();
  const a = createStruggles({ dir, now: () => 1000 });
  assert.equal(a.gatewayStart(), false);
  assert.equal(a.count(), 0);
  assert.ok(fs.existsSync(path.join(dir, 'struggles-run.json')));
  const b = createStruggles({ dir, now: () => 2000 });
  assert.equal(b.gatewayStart(), true);
  assert.equal(b.count(), 1);
  assert.match(b.report().text, /1x restarted after a crash/);
  const c = createStruggles({ dir, now: () => 3000 });
  assert.equal(c.gatewayStart(), true);
  assert.match(c.report().text, /2x restarted after a crash/, 'still crashed until close');
  c.gatewayClose();
  assert.equal(fs.existsSync(path.join(dir, 'struggles-run.json')), false);
  const d = createStruggles({ dir, now: () => 4000 });
  assert.equal(d.gatewayStart(), false);
  assert.match(d.report().text, /2x restarted after a crash/);
  d.gatewayClose();
});

test('the owner routes work on this Mac only, and an Origin header or another machine is refused', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const no = await w.call('GET', '/v1/struggles');
    assert.equal(no.status, 200);
    assert.deepEqual(Object.keys(no.body).sort(), ['count', 'header', 'lines', 'system', 'text', 'version', 'weekly']);
    assert.equal(no.body.count, 0);
    const added = await w.call('POST', '/v1/struggles', { body: { do: 'add', text: 'it happened again <script>alert(1)</script>' } });
    assert.equal(added.status, 200);
    assert.equal(added.body.count, 1);
    assert.deepEqual(added.body.lines.map((l) => l.text), ['it happened again <script>alert(1)</script>']);
    const id = added.body.lines[0].id;
    const removed = await w.call('POST', '/v1/struggles', { body: { do: 'remove', id } });
    assert.equal(removed.body.count, 0);
    assert.equal((await w.call('POST', '/v1/struggles', { body: { do: 'nope' } })).status, 400);
    const withOrigin = await w.call('POST', '/v1/struggles', { body: { do: 'add', text: 'from a web page' }, headers: { Origin: 'https://evil.test' } });
    assert.equal(withOrigin.status, 403);
    assert.equal((await w.call('GET', '/v1/struggles', { headers: { Origin: 'https://evil.test' } })).status, 403);
    assert.equal((await w.call('POST', '/v1/struggles', { body: { do: 'add', text: 'x' }, token: null })).status, 401);
    const list = await w.call('GET', '/v1/struggles');
    assert.equal(list.body.count, 0, 'refused calls did not store anything');
    const agent = await w.call('POST', '/agent/note', { body: { text: 'agent thinks the setup step failed', pid: 1, cwd: '/tmp' }, token: null, headers: { 'x-crew-agent-token': w.app.config.agentToken } });
    assert.equal(agent.status, 200);
    const after = await w.call('GET', '/v1/struggles');
    assert.equal(after.body.count, 1);
    assert.match(after.body.text, /said by an agent: agent thinks the setup step failed/);
  } finally {
    await w.close();
  }
});
