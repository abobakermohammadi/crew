import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRemotes } from '../remotes.mjs';
import { world } from './helpers.mjs';

test('every chat says where it is: this Mac, a computer that is off, and cloud chats Crew started', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const dir = w.env.CREW_CONFIG_DIR;
    fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
    const job = (id, open) => ({ id, state: 'done', open, cloud: { name: 'shop', title: 'Cloud job', at: Date.now() - 1000 } });
    fs.writeFileSync(path.join(dir, 'projects', 'jobs.json'), JSON.stringify({ a: job('a', 'https://claude.ai/code/session_abc123'), b: job('b', 'https://example.com/x') }));
    await w.agent('Fix the login page');
    const agents = (await w.state()).agents;
    assert.ok(agents.every((a) => ['mac', 'pc', 'cloud'].includes(a.where)));
    assert.equal(agents.find((a) => a.title === 'Fix the login page').where, 'mac');
    const cloud = agents.filter((a) => a.where === 'cloud');
    assert.deepEqual(cloud.map((a) => [a.title, a.project, a.url, a.canSend]), [['Cloud job', 'shop', 'https://claude.ai/code/session_abc123', false]]);
    assert.deepEqual((await w.call('GET', `/v1/chat?agent=${cloud[0].id}`)).body.messages, []);
  } finally {
    await w.close();
  }
});

test('an offline computer keeps its last chats, also across a restart', () => {
  const file = path.join(fs.mkdtempSync('/tmp/crew-where-'), 'seen.json');
  try {
    const make = (offlineMs) => createRemotes({ localName: () => 'Mac', tidy: String, file, offlineMs });
    make().report({ name: 'PC', platform: 'windows', sessions: [{ id: 's1', tool: 'Codex', title: 'On the PC', state: 'working', at: Date.now() }] });
    const [pc] = make(-1).list();
    assert.deepEqual([pc.name, pc.connected, pc.sessions.map((s) => s.title)], ['PC', false, ['On the PC']]);
    assert.ok(pc.seenAt > 0);
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});
