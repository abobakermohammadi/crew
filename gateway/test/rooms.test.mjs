// The gateway side of Rooms, with fake projects, remotes and runner. No real CLIs, no server.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createMachine } from '../projects/machine.mjs';
import { createPlaces, createRoomsGateway, ghPrivate } from '../rooms.mjs';

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function world(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-gw-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, env });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  return { tmp, repo, config: { dir: path.join(tmp, 'config'), home: tmp, env } };
}

test('every call of the contract has a route; an unused feature loads and writes nothing', async (t) => {
  const w = world(t);
  const gateway = createRoomsGateway({
    config: w.config, limits: async () => ({ tools: [] }), health: async () => ({}), paused: (h) => (h === 'antigravity' ? 'Resting by your choice.' : null),
    overrides: {
      findProject: async (id) => (id === 'p1' ? { name: 'repo', path: w.repo, key: 'local:x' } : null),
      accounts: { list: async () => ({ accounts: [] }), launch: async (id, start) => start() },
      runner: { harnesses: ['claude', 'codex', 'antigravity'], run: async () => ({ text: '{"say":"ok"}' }) },
      engine: { skillsDir: path.join(w.tmp, 'skills') },
      meters: {}, // never ask the real CLIs
    },
  });
  t.after(() => gateway.close());
  const bodies = new Map();
  const match = gateway.routes({ json: async (req) => bodies.get(req), seconds: () => 0 });
  const call = async (name, body, query = '') => {
    const req = {};
    bodies.set(req, body);
    const route = match(name);
    assert.ok(route, name);
    return route(req, new URLSearchParams(query), undefined);
  };

  assert.deepEqual(await call('GET /v1/rooms'), { rooms: [] });
  assert.ok(!fs.existsSync(path.join(w.config.dir, 'rooms')));
  const members = [
    { role: 'lead', name: 'Opus', harness: 'claude', model: 'opus', job: '' },
    { role: 'worker', name: 'Sonnet', harness: 'claude', model: 'sonnet', job: '' },
  ];
  await assert.rejects(call('POST /v1/rooms', { members: [{ harness: 'antigravity' }] }), /by your choice/);
  const { room } = await call('POST /v1/rooms', { title: 't', goal: 'g', projectId: 'p1', members, push: false, stopAt: 96, requestId: 'req-000001' });
  assert.equal(room.budget.stopAt, 96);
  assert.equal((await call('GET /v1/rooms')).rooms.length, 1);
  const at = `/v1/rooms/${room.id}`;
  assert.equal((await call(`GET ${at}`)).room.id, room.id);
  for (const action of ['plan','go']) await assert.rejects(call(`POST ${at}/${action}`, {}), { status: 403 });
  const owner = gateway.routes({json:async req=>req.body,seconds:()=>0,ownApp:req=>{
    if (!req.native || req.origin) throw Object.assign(new Error('Owner only'),{status:403});
  }});
  const move = owner(`POST ${at}/plan`);
  const go = owner(`POST ${at}/go`);
  await assert.rejects(go({native:true,origin:'page'}),{status:403});
  await assert.rejects(move({}),{status:403});
  const updated = await move({native:true,body:{do:'days',days:3}});
  assert.equal(updated.plan.days,3);
  assert.equal(updated.plan.rev,updated.rev);
  await assert.rejects(go({native:true,body:{rev:updated.rev}}),{status:409});
  await call(`POST ${at}/say`, { text: 'hi', requestId: 'say-000001' });
  await call(`POST ${at}/card`, { add: { words: 'make it glow' }, requestId: 'card-000001' });
  assert.equal((await call(`GET ${at}`)).cards[0].words, 'make it glow');
  await call(`POST ${at}/check`, { check: null });
  await assert.rejects(call(`POST ${at}/idea`, { idea: 'nope', answer: 'yes' }), { status: 404 });
  await assert.rejects(call(`GET ${at}/file`, undefined, 'ref=../../gateway.json'), { status: 404 });
  await call(`POST ${at}/control`, { do: 'pause' }).catch((e) => assert.equal(e.status, 409));
  await call('POST /v1/rooms/rules', { rules: { always: ['x'] }, members: [] });
  assert.deepEqual((await call('GET /v1/rooms/rules')).rules.always, ['x']);
  assert.equal((await call('GET /v1/rooms/places', undefined, 'projectId=p1')).places[1].ok, false);
  for (const name of ['DELETE /v1/rooms', `POST ${at}/file`, `GET ${at}/say`, 'GET /v1/rooms/../x', 'GET /v1/roomsx']) assert.equal(match(name), undefined, name);
});

test('places: the Windows PC is followed to a saved branch; a cloud page is not a started agent', async () => {
  const sent = [];
  const sessions = [{ id: 's-1', state: 'working' }];
  const remotes = {
    list: () => [{ name: 'PC', connected: true, sessions }],
    run: async (machine, command, fields) => {
      sent.push([command, fields]);
      return command === 'session-open' ? { result: { branch: fields.branch, sessionId: 's-1' } } : { result: { head: 'abc' } };
    },
  };
  let privacy = true;
  const places = createPlaces({
    projects: { options: async () => ({ places: [{ place: 'mac', ok: true, agents: ['claude'] }, { place: 'windows', ok: true, agents: ['claude', 'codex'] }] }) },
    remotes, findProject: async () => ({ key: 'github.com/o/r' }), visibility: async () => privacy,
  });
  const listed = await places.list('p1');
  assert.deepEqual(listed.map((p) => [p.place, p.agents]), [['windows', ['claude']]]);
  assert.ok(listed[0].notes.codex);
  assert.deepEqual(await places.remote('p1'), { repo: 'github.com/o/r', private: true });
  const req = { requestId: 'room-x-r1-t1', place: 'windows', projectId: 'p1', repo: 'github.com/o/r', named: false, branch: 'crew/room-x-r1-t1', head: 'a'.repeat(40), harness: 'claude', note: 'do it' };
  const { ref } = await places.start(req);
  assert.equal(sent[0][1].mode, 'edits');
  assert.deepEqual(await places.check(ref), { state: 'running' });
  sessions[0].state = 'done';
  assert.deepEqual(await places.check(ref), { state: 'done', head: 'abc' });
  assert.deepEqual([sent.at(-1)[0], sent.at(-1)[1].expectRepo, sent.at(-1)[1].expectBranch, sent.at(-1)[1].base], ['session-save', req.repo, req.branch, req.head]);
  privacy = false; // made public meanwhile: nothing is saved or pushed
  const before = sent.length;
  assert.equal((await places.check(ref)).state, 'failed');
  assert.equal(sent.length, before);
  assert.equal((await places.start({ ...req, place: 'cloud' })).manual, true);
  assert.deepEqual(await places.stop(ref), { stopped: false });
});

test('only PRIVATE is private', async (t) => {
  const w = world(t);
  const bin = path.join(w.tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho "$SAYS"\n', { mode: 0o700 });
  for (const [says, is] of [['PRIVATE', true], ['INTERNAL', false], ['PUBLIC', false]]) {
    assert.equal(await ghPrivate({ PATH: `${bin}:/usr/bin:/bin`, SAYS: says })('github.com/o/r'), is, says);
  }
});

test('the save on the other machine pushes only the agreed repo, branch and base', async (t) => {
  const w = world(t);
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, env, encoding: 'utf8' }).trim();
  const bare = path.join(w.tmp, 'remote.git');
  fs.mkdirSync(bare);
  git(bare, 'init', '-q', '--bare');
  git(w.repo, 'remote', 'add', 'origin', bare);
  git(w.repo, 'push', '-q', 'origin', 'main');
  const base = git(w.repo, 'rev-parse', 'HEAD');
  const wt = path.join(w.tmp, 'wt');
  git(w.repo, 'worktree', 'add', '-q', '-b', 'crew/room-x-r1-t1', wt);
  fs.writeFileSync(path.join(wt, 'b.txt'), 'b\n');
  const gitEnv = { ...env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const machine = createMachine({ home: w.tmp, env: gitEnv, dir: path.join(w.tmp, 'm'), roots: [], sessions: async () => [{ id: 's-1', cwd: wt }] });
  const { remoteKey } = await import('../projects/git.mjs');
  const good = { session: 's-1', expectRepo: remoteKey(bare), expectBranch: 'crew/room-x-r1-t1', base };
  const pushed = () => git(bare, 'for-each-ref', '--format=%(refname:short)').split('\n');
  let n = 0;
  const save = (fields) => machine.run('session-save', { ...good, ...fields, requestId: `save-000${++n}` });
  await assert.rejects(save({ expectRepo: 'github.com/o/other' }), /not the agreed one/);
  await assert.rejects(save({ expectBranch: 'crew/room-x-r1-t2' }), /not on the agreed branch/);
  await assert.rejects(save({ base: 'b'.repeat(40) }), /does not build on/);
  git(w.repo, 'config', 'remote.origin.pushurl', '/elsewhere');
  await assert.rejects(save({}), /not the agreed one/);
  git(w.repo, 'config', '--unset', 'remote.origin.pushurl');
  assert.deepEqual(pushed(), ['main']);
  await save({});
  assert.deepEqual(pushed(), ['crew/room-x-r1-t1', 'main']);
});
