// Chats and skills of Crew's own accounts, with made-up files in a temporary home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createAccountHomes } from '../accounthomes.mjs';
import { createLogins } from '../projects/logins.mjs';
import { copySkills, skillsNote } from '../projects/skills.mjs';
import { createUsage } from '../usage.mjs';
import { createClaudeWorkers } from '../workers.mjs';
import { world } from './helpers.mjs';

const ID = 'a-00000000000000aa';
const lines = (...records) => records.map((r) => JSON.stringify(r)).join('\n') + '\n';
const codexChat = (id, cwd, at = new Date().toISOString()) => lines(
  { type: 'session_meta', timestamp: at, payload: { id, cwd } },
  { type: 'turn_context', timestamp: at, payload: { model: 'gpt-x' } },
  { type: 'response_item', timestamp: at, payload: { type: 'message', role: 'user', content: [{ text: 'fix the login' }] } },
  { type: 'response_item', timestamp: at, payload: { type: 'message', role: 'assistant', content: [{ text: 'done it' }] } },
  { type: 'event_msg', timestamp: at, payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 10, output_tokens: 5 }, total_token_usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } } },
  { type: 'event_msg', timestamp: at, payload: { type: 'task_complete' } },
);

function setup(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-homes-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.config', 'crew');
  const account = path.join(dir, 'logins', `codex-${ID}`);
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, text);
    return file;
  };
  put(path.join(dir, 'logins.json'), JSON.stringify({ accounts: [{ id: ID, tool: 'codex', name: 'Team Berlin' }] }));
  return { home, dir, account, put };
}

test('chats in an account folder are listed once, with the account’s name, and links are not followed', (t) => {
  const w = setup(t);
  w.put(path.join(w.account, 'sessions/2026/12/30/rollout-1-s1.jsonl'), codexChat('session-one', '/x/app'));
  w.put(path.join(w.home, 'outside/rollout-2-s2.jsonl'), codexChat('session-two', '/x/app'));
  fs.symlinkSync(path.join(w.home, 'outside'), path.join(w.account, 'sessions/linked'));
  const homes = createAccountHomes({ dir: w.dir });
  assert.deepEqual(homes.sessions('Mac').map((s) => [s.id, s.account, s.title, s.project, s.state, s.tool]), [['session-one', 'Team Berlin', 'fix the login', 'app', 'done', 'Codex']]);
  assert.equal(homes.roots('codex').length, 1);
});

test('the gateway lists, reads and counts them like any other chat, and counts a moved one once', async () => {
  const server = await world({ brain: false, orca: false });
  try {
    const { dir } = server.app.config;
    const { home } = server;
    const text = codexChat('session-moved', path.join(home, 'app'));
    const at = path.join(dir, 'logins', `codex-${ID}`, 'sessions/2026/12/30/rollout-1-session-moved.jsonl');
    fs.mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 });
    fs.writeFileSync(at, text);
    fs.mkdirSync(path.join(home, '.codex/sessions'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex/sessions/rollout-1-session-moved.jsonl'), text);
    fs.writeFileSync(path.join(dir, 'logins.json'), JSON.stringify({ accounts: [{ id: ID, tool: 'codex', name: 'Team Berlin' }] }));
    let agent;
    for (let i = 0; i < 100 && !agent; i++) {
      agent = (await server.call('GET', '/v1/state')).body.agents.find((a) => a.account === 'Team Berlin');
      if (!agent) await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(agent?.title, 'fix the login');
    const chat = (await server.call('GET', `/v1/chat?agent=${agent.id}`)).body;
    assert.deepEqual(chat.messages.map((m) => m.text), ['fix the login', 'done it']);
    const homes = createAccountHomes({ dir });
    const usage = createUsage({ home, dir: path.join(home, 'u'), env: {}, pauseMs: 0, accountRoots: homes.roots });
    const count = async (u) => {
      await u.scan();
      return fs.readdirSync(path.join(home, 'u', 'stats')).filter((n) => n.startsWith('day-'))
        .flatMap((n) => Object.values(JSON.parse(fs.readFileSync(path.join(home, 'u', 'stats', n), 'utf8')).per));
    };
    assert.deepEqual((await count(usage)).map((s) => [s.m, s.k['codex|gpt-x']]), [[2, [10, 5, 0, 0]]]);
  } finally {
    await server.close();
  }
});

test('workers of a chat in an account folder are found', (t) => {
  const w = setup(t);
  const projects = path.join(w.dir, 'logins', 'claude-x', 'projects');
  w.put(path.join(projects, 'p/lead.jsonl'), lines({ type: 'user', cwd: '/x' }));
  w.put(path.join(projects, 'p/lead/subagents/agent-1.jsonl'), lines({ type: 'user', cwd: '/x' }));
  const scan = createClaudeWorkers({ home: w.home, more: () => [projects] });
  assert.deepEqual(scan(Date.now()).workers.map((x) => x.parentKey), ['lead']);
});

test('a conversation only an account has goes on with that account', (t) => {
  const w = setup(t);
  w.put(path.join(w.account, 'sessions/rollout-1-session-own.jsonl'), 'x');
  const logins = createLogins({ env: { CREW_METERS: 'off' }, home: w.home, dir: w.dir });
  assert.equal(logins.follow('codex', 'session-own').account, ID);
  w.put(path.join(w.home, '.codex/sessions/rollout-1-session-normal.jsonl'), 'x');
  assert.equal(logins.follow('codex', 'session-normal'), undefined);
});

test('skills come along from real files, without links out, hooks or rights to run, and again when changed', (t) => {
  const w = setup(t);
  const tool = path.join(w.home, '.claude');
  const skills = path.join(tool, 'skills');
  fs.mkdirSync(w.account, { recursive: true, mode: 0o700 });
  w.put(path.join(skills, 'good/SKILL.md'), '---\nname: good\n---\nv1');
  fs.chmodSync(w.put(path.join(skills, 'good/run.sh'), '#!/bin/sh'), 0o755);
  w.put(path.join(skills, 'good/settings.json'), 's3cret');
  w.put(path.join(skills, 'good/hooks/h.sh'), 's3cret');
  w.put(path.join(skills, 'hooked/SKILL.md'), '---\nname: h\nhooks:\n  Stop: []\n---\n');
  w.put(path.join(w.home, '.agents/skills/shared/SKILL.md'), 'shared');
  fs.symlinkSync(path.join(w.home, '.agents/skills/shared'), path.join(skills, 'shared'));
  w.put(path.join(w.home, 'secret/SKILL.md'), 's3cret');
  fs.symlinkSync(path.join(w.home, 'secret'), path.join(skills, 'leak'));
  w.put(path.join(skills, 'sneaky/SKILL.md'), 'x');
  fs.symlinkSync(path.join(w.home, 'secret/SKILL.md'), path.join(skills, 'sneaky/more.md'));
  w.put(path.join(w.account, 'skills/.system/own'), 'theirs');

  copySkills(w.home, tool, w.account);
  const got = path.join(w.account, 'skills');
  assert.deepEqual(fs.readdirSync(got).sort(), ['.system', 'good', 'shared']);
  assert.deepEqual(fs.readdirSync(path.join(got, 'good')).sort(), ['SKILL.md', 'run.sh']);
  assert.equal(fs.statSync(path.join(got, 'good/run.sh')).mode & 0o111, 0);
  assert.deepEqual(skillsNote(w.account).skillsLeft, ['hooked', 'leak', 'sneaky']);

  w.put(path.join(skills, 'good/SKILL.md'), '---\nname: good\n---\nsecond');
  fs.rmSync(path.join(skills, 'shared'));
  copySkills(w.home, tool, w.account);
  assert.match(fs.readFileSync(path.join(got, 'good/SKILL.md'), 'utf8'), /second/);
  assert.deepEqual(fs.readdirSync(got).sort(), ['.system', 'good']);
});
