import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHello, detectExisting, summarizeTools, topicsFor } from '../hello.mjs';
import { isPairedPhoneRoute } from '../telegram-session.mjs';
import { world, until } from './helpers.mjs';

const HELLO_JSON = path.resolve(import.meta.dirname, '..', '..', 'web', 'hello.json');

test('hello.json: one topics list per device, never promises rooms or browser on pc, no unfinished names', () => {
  const data = JSON.parse(fs.readFileSync(HELLO_JSON, 'utf8'));
  const expectedIds = ['chats', 'rooms', 'safety', 'accounts', 'connectors', 'devices', 'telegram', 'sharing', 'limits'];
  assert.deepEqual(data.topics.map((t) => t.id), expectedIds);

  for (const device of ['mac', 'windows', 'pc', 'iphone', 'mini']) {
    const list = topicsFor(data, device);
    assert.ok(list.length >= 7);
    for (const t of list) {
      assert.ok(t.sentences.length >= 2 && t.sentences.length <= 3, `${device}.${t.id} should have 2-3 short sentences`);
      const text = `${t.label} ${t.sentences.join(' ')}`;
      assert.doesNotMatch(text, /\b(VPN|tailnet|daemon|LLM|OAuth|RPC)\b/i, `${device}.${t.id} uses jargon`);
    }
  }

  // PC alone: never promises rooms or the agents' browser.
  const pcTopics = topicsFor(data, 'pc');
  assert.equal(pcTopics.some((t) => t.id === 'rooms'), false);
  for (const t of pcTopics) {
    const text = `${t.label} ${t.sentences.join(' ')}`.toLowerCase();
    assert.equal(text.includes('room'), false, `pc.${t.id} must not promise rooms`);
    assert.equal(text.includes('browser'), false, `pc.${t.id} must not promise agents browser`);
  }

  // Windows paired to Mac, iPhone, Mini: never promise agents' browser either.
  for (const device of ['windows', 'iphone', 'mini']) {
    for (const t of topicsFor(data, device)) {
      const text = `${t.label} ${t.sentences.join(' ')}`.toLowerCase();
      assert.equal(text.includes('browser'), false, `${device}.${t.id} must not promise agents browser`);
    }
  }

  // Mini app excludes sharing (struggles/updates/send-to-crew are ownApp-only).
  const miniTopics = topicsFor(data, 'mini');
  assert.equal(miniTopics.some((t) => t.id === 'sharing'), false);
  assert.equal(miniTopics.some((t) => t.id === 'rooms'), true);

  // Mac includes browser mention in chats and all 9 topics.
  const macTopics = topicsFor(data, 'mac');
  assert.equal(macTopics.length, 9);
  assert.match(macTopics.find((t) => t.id === 'chats').sentences.join(' '), /browser/i);
  for (const device of ['mac', 'windows', 'pc']) {
    const topic = topicsFor(data, device).find((t) => t.id === 'telegram');
    assert.equal(topic?.target, 'telegram');
    assert.equal(topic?.showLabel, 'Show me');
  }
  assert.equal(topicsFor(data, 'iphone').some((t) => t.id === 'telegram'), false);
});

test('summarizeTools reports real computer state plainly', () => {
  assert.equal(
    summarizeTools([
      { id: 'claude', name: 'Claude Code', installed: true, signedIn: true },
      { id: 'codex', name: 'Codex', installed: true, signedIn: true },
      { id: 'agy', name: 'Antigravity', installed: false, signedIn: false },
    ]),
    'I found Codex and Claude. Antigravity is missing, want it?',
  );
  assert.equal(
    summarizeTools([
      { id: 'claude', name: 'Claude Code', installed: true, signedIn: false },
      { id: 'codex', name: 'Codex', installed: true, signedIn: true },
      { id: 'antigravity', name: 'Antigravity', installed: true, signedIn: true },
    ]),
    "I found Codex, Claude, and Antigravity. Claude isn't signed in yet.",
  );
  assert.equal(
    summarizeTools([
      { id: 'claude', name: 'Claude Code', installed: false },
      { id: 'codex', name: 'Codex', installed: false },
      { id: 'agy', name: 'Antigravity', installed: false },
    ]),
    "I didn't find Codex, Claude, and Antigravity on this computer yet. Want to install one?",
  );
});

test('existing user detection ignores ~/.claude history and catches prior Crew history', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-hello-existing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configDir = path.join(dir, 'config');
  fs.mkdirSync(configDir, { recursive: true });
  // Empty Crew config: brand new user.
  assert.equal(detectExisting({ configDir }), false);

  // Adding Crew logins or chief conversation marks existing user.
  const chiefDir = path.join(configDir, 'chief');
  fs.mkdirSync(chiefDir, { recursive: true });
  fs.writeFileSync(path.join(chiefDir, 'conversation.jsonl'), '{"id":"m1","role":"owner","text":"hi"}\n');
  assert.equal(detectExisting({ configDir, chiefDir }), true);

  const hello = createHello({ configDir, chiefDir });
  const st = hello.status({ device: 'mac' });
  assert.equal(st.status, 'existing');
  assert.equal(st.existing, true);
  assert.ok(st.quietLine.includes('/tour'));
});

test('seen once per person across devices, skip works, replay does not duplicate met line', async (t) => {
  const real = await import('../../chief/chief.mjs');
  const { loadChiefConfig } = await import('../../chief/config.mjs');
  const dec31 = Date.UTC(2026, 11, 31, 12, 0, 0);
  const w = await world({
    brain: false,
    orca: false,
    extra: {
      now: () => dec31,
      welcomeTools: async () => [
        { id: 'codex', name: 'Codex', installed: true, signedIn: true },
        { id: 'claude', name: 'Claude Code', installed: true, signedIn: true },
        { id: 'antigravity', name: 'Antigravity', installed: false, signedIn: false },
      ],
      modules: {
        projects: null,
        chief: { ...real, loadChiefConfig },
        chiefDeps: { providers: [], telegram: false },
      },
    },
  });
  t.after(() => w.close());

  // Mac sees welcome first.
  const first = await w.call('GET', '/v1/welcome?device=mac');
  assert.equal(first.status, 200);
  assert.equal(first.body.status, 'welcome');
  assert.equal(first.body.toolsSummary, 'I found Codex and Claude. Antigravity is missing, want it?');
  assert.equal(first.body.topics.length, 9);

  // Save optional name and complete welcome.
  const named = await w.call('POST', '/v1/welcome', { body: { do: 'name', name: 'Sam\n' } });
  assert.equal(named.status, 200);
  assert.equal(named.body.name, 'Sam');

  const done = await w.call('POST', '/v1/welcome', { body: { do: 'complete', device: 'mac' } });
  assert.equal(done.status, 200);
  assert.equal(done.body.status, 'done');
  assert.equal(done.body.seen, true);
  assert.equal(done.body.metDay, '31 December');

  // Another device (iPhone / Windows / Mini) sees done immediately — once per person.
  for (const dev of ['iphone', 'windows', 'pc', 'mini']) {
    const other = await w.call('GET', `/v1/welcome?device=${dev}`);
    assert.equal(other.body.status, 'done');
    assert.equal(other.body.name, 'Sam');
  }

  // Alfred's chat has exactly one quiet line ("We met on 31 December."), not fake messages.
  await until(async () => (await w.call('GET', '/v1/chat?agent=chief')).body.messages.length > 0);
  const chat1 = await w.call('GET', '/v1/chat?agent=chief');
  assert.equal(chat1.body.messages.length, 1);
  assert.equal(chat1.body.messages[0].role, 'tool');
  assert.equal(chat1.body.messages[0].card, 'met');
  assert.equal(chat1.body.messages[0].text, 'We met on 31 December.');

  // Replay (/tour) brings welcome back, and finishing again never duplicates "We met on 31 December."
  const replay = await w.call('GET', '/v1/welcome?device=iphone&replay=1');
  assert.equal(replay.body.status, 'welcome');
  assert.equal(replay.body.replay, true);
  await w.call('POST', '/v1/welcome', { body: { do: 'complete', device: 'iphone' } });
  const chat2 = await w.call('GET', '/v1/chat?agent=chief');
  assert.equal(chat2.body.messages.length, 1);
});

test('skip marks seen immediately and Telegram paired route allows /v1/welcome only', async (t) => {
  assert.equal(isPairedPhoneRoute('GET', '/v1/welcome'), true);
  assert.equal(isPairedPhoneRoute('POST', '/v1/welcome'), true);
  assert.equal(isPairedPhoneRoute('GET', '/v1/setup'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-hello-skip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let metLines = [];
  const hello = createHello({
    configDir: dir,
    now: () => Date.UTC(2026, 11, 31, 15, 0, 0),
    onMet: (line) => metLines.push(line),
  });
  assert.equal(hello.status({ device: 'pc' }).status, 'welcome');
  const skipped = await hello.act({ do: 'skip' }, { device: 'pc' });
  assert.equal(skipped.status, 'done');
  assert.equal(skipped.seen, true);
  assert.deepEqual(metLines, ['We met on 31 December.']);
});
