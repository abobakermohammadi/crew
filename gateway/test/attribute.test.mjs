import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { sleep, until, world } from './helpers.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8DwnwEImBigAAQYABckAgEpkoGRAAAAAElFTkSuQmCC', 'base64');
const use = (name, input, id = 'x') => ({ type: 'assistant', timestamp: new Date().toISOString(), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });

function agentPost(w, route, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request({ host: '127.0.0.1', port: w.app.port, method: 'POST', path: route, rejectUnauthorized: false, agent: false,
      headers: { 'X-Crew-Agent-Token': w.app.config.agentToken, 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve(JSON.parse(text)));
    });
    req.on('error', reject);
    req.end(data);
  });
}
function subagent(w, id, records) {
  const base = path.join(w.home, '.claude', 'projects', '-x', 's1', 'subagents', `agent-${id}`);
  fs.mkdirSync(path.dirname(base), { recursive: true });
  fs.appendFileSync(`${base}.jsonl`, records.map((r) => JSON.stringify(r) + '\n').join(''));
  fs.writeFileSync(`${base}.meta.json`, JSON.stringify({ description: `Task ${id}`, spawnDepth: 1 }));
  return `${base}.jsonl`;
}

test('shares and hands are credited to the sub-agent that made them, or to the lead when unsure', async () => {
  const w = await world({ brain: false, orca: false, extra: { feed: { refreshMs: 0 } } });
  try {
    await w.agent('Fix the login page');
    const one = subagent(w, 'one', [use('mcp__crew__share', { title: 'Found it', text: 'here' })]);
    subagent(w, 'two', [use('mcp__crew__share', { title: 'Same words' })]);
    subagent(w, 'three', [use('mcp__crew__share', { title: 'Same words' })]);
    await agentPost(w, '/agent/share', { title: 'Found it', text: 'here', cwd: '/x/sundial' });
    await agentPost(w, '/agent/share', { title: 'Same words', cwd: '/x/sundial' });
    const feed = async () => Object.fromEntries((await w.call('GET', '/v1/feed')).body.items.map((i) => [i.title, i]));
    await until(async () => (await feed())['Found it']?.worker === 'Task one');

    // The transcript line can land just after the call does.
    await agentPost(w, '/agent/hands', { reason: 'Sign in', app: 'Chrome', cwd: '/x/sundial' });
    await sleep(100);
    fs.appendFileSync(one, JSON.stringify(use('mcp__crew__ask_for_hands', { reason: 'Sign in', app: 'Chrome' })) + '\n');
    await until(async () => (await w.state()).hands[0]?.worker === 'Task one');
    assert.equal((await feed())['Same words'].worker, undefined);

    // Files and links a sub-agent sent carry its name too.
    const shot = path.join(w.dir, 'shot.png');
    fs.writeFileSync(shot, PNG);
    fs.appendFileSync(one, [
      use('SendUserFile', { files: [shot], caption: 'From a helper' }, 's'),
      { type: 'user', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 's', content: 'ok' }] } },
    ].map((r) => JSON.stringify(r) + '\n').join(''));
    await until(async () => (await feed())['From a helper']?.worker === 'Task one');
  } finally {
    await w.close();
  }
});

test('saved items are flagged, filtered and never expire', async () => {
  const w = await world({ brain: false, orca: false, extra: { feed: { refreshMs: 0 } } });
  try {
    const inbox = path.join(w.env.CREW_DECK_DIR, 'inbox', 'r1');
    fs.mkdirSync(inbox, { recursive: true });
    fs.writeFileSync(path.join(inbox, 'image.png'), PNG);
    fs.writeFileSync(path.join(inbox, 'item.json'), JSON.stringify({ title: 'Keep me', at: Date.now() - 1000, image: 'image.png' }));
    const first = (await w.call('GET', '/v1/feed')).body.items[0];
    assert.equal(first.saved, false);
    assert.equal((await w.call('POST', '/v1/feed/save', { body: { id: first.id, on: true } })).status, 200);
    assert.equal((await w.call('POST', '/v1/feed/save', { body: { id: 'nope', on: true } })).status, 404);
    fs.rmSync(path.join(w.env.CREW_DECK_DIR, 'inbox'), { recursive: true });

    // Forty days later: an unsaved item would be gone.
    const index = path.join(w.env.CREW_CONFIG_DIR, 'feed.json');
    const items = JSON.parse(fs.readFileSync(index));
    items[0].at = Date.now() - 40 * 24 * 3600_000;
    items.push({ ...items[0], id: 'old-unsaved', saved: false, image: undefined });
    fs.writeFileSync(index, JSON.stringify(items));
    const { createFeed } = await import('../feed.mjs');
    const feed = createFeed({ dir: w.env.CREW_CONFIG_DIR, deckDir: w.env.CREW_DECK_DIR, env: w.env, tidy: String, refreshMs: 0 });
    feed.share({ title: 'new one' }, { project: 'x', by: 'agent' }); // saving the index trims it
    assert.deepEqual(feed.page({ saved: true }).items.map((i) => [i.title, i.saved, i.hasImage]), [['Keep me', true, true]]);
    assert.ok(!feed.page({}).items.some((i) => i.id === 'old-unsaved'));
    assert.equal((await feed.image({ id: first.id, size: 'full' })).type, 'image/png');
  } finally {
    await w.close();
  }
});

test('on a home screen where nothing changes, it looks less often', async () => {
  const w = await world({ brain: false, orca: false, timings: { calmAfterMs: 400, calmMs: 2000, calmTeamsMs: 5000, activeMs: 100, teamsMs: 100 } });
  try {
    await w.agent('Fix the login page');
    let asked = 0;
    const data = w.deck.data;
    w.deck.reply['/api/agents'] = () => (asked++, data);
    await sleep(900); // settles into calm
    asked = 0;
    const scans = w.app.scanStats().scans;
    await w.state();
    await sleep(1200);
    assert.ok(asked <= 2, `${asked} polls while calm (about 12 when busy)`);
    assert.ok(w.app.scanStats().scans - scans <= 1);
  } finally {
    await w.close();
  }
});
