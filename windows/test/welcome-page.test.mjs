import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';

class Node {
  constructor(tag) {
    Object.assign(this, { tag, kids: [], className: '', events: {}, value: '', dataset: {} });
  }
  append(...kids) {
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) this.kids.push(k);
  }
  replaceChildren(...kids) {
    this.kids = [];
    this.append(...kids);
  }
  setAttribute() {}
  addEventListener(name, fn) {
    this.events[name] = fn;
  }
  getContext() {
    return { fillStyle: '', fillRect() {} };
  }
  closest() {
    return null;
  }
  get text() {
    return this.kids.map((k) => (typeof k === 'string' || typeof k === 'number' ? String(k) : k.text)).join(' ');
  }
  find(label) {
    if ((this.tag === 'button' || this.tag === 'a') && this.text.trim() === label) return this;
    for (const k of this.kids) {
      if (typeof k !== 'string' && typeof k !== 'number') {
        const found = k.find(label);
        if (found) return found;
      }
    }
  }
  findInput() {
    if (this.tag === 'input') return this;
    for (const k of this.kids) {
      if (typeof k !== 'string' && typeof k !== 'number') {
        const found = k.findInput();
        if (found) return found;
      }
    }
  }
}

globalThis.document = {
  createElement: (t) => new Node(t),
  createElementNS: (_, t) => new Node(t),
  querySelector: () => new Node('div'),
};
globalThis.window = {
  matchMedia: () => ({ matches: true }), // reduced motion immediate reveal
};

const helloData = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'web', 'hello.json'), 'utf8'));
const { createTalk, filterTopicsLocal, summarizeToolsLocal, welcome } = await import('../../web/welcome.mjs');

test('createTalk reveals step by step when motion is on, or all at once on tap / reduced motion', async () => {
  let changes = 0;
  let reduced = false;
  const talk = createTalk({ onChange: () => changes++, isReduced: () => reduced, delayMs: 25 });
  talk.start(helloData);
  // First line appears immediately; intro lines wait in pending.
  assert.equal(talk.state.entries.length, 1);
  assert.equal(talk.state.entries[0].text, "Hi, I'm Alfred. I look after your crew.");
  assert.equal(talk.state.typing, true);

  // Tap reveals all remaining lines at once.
  assert.equal(talk.revealNow(), true);
  assert.equal(talk.state.typing, false);
  assert.equal(talk.state.entries.length, 3);

  // With reduced motion, submitName reveals all lines at once without waiting.
  reduced = true;
  talk.submitName('Sam', 'I found Codex and Claude. Antigravity is missing, want it?');
  assert.equal(talk.state.typing, false);
  assert.ok(talk.state.entries.some((e) => e.text?.includes('Good to meet you, Sam.')));
  assert.ok(talk.state.entries.some((e) => e.text === 'I found Codex and Claude. Antigravity is missing, want it?'));
  talk.destroy();
  assert.ok(changes > 0);
});

test('Windows PC alone welcome joins Alfred talk with real install/sign-in/adopt buttons and excludes rooms/browser', async () => {
  const posts = [];
  let finished = null;
  let openedTarget = null;
  let savedName = '';
  const pcTopics = filterTopicsLocal(helloData, 'pc');

  const view = welcome({
    alone: true,
    redraw: () => {},
    onName: (n) => (savedName = n),
    openTarget: (t) => (openedTarget = t),
    done: (res) => (finished = res),
    get: async (route) => {
      if (route === 'welcome') {
        const tools = [
          { id: 'codex', name: 'Codex', installed: true, signedIn: true },
          { id: 'claude', name: 'Claude Code', installed: true, signedIn: false },
          { id: 'agy', name: 'Antigravity', installed: false, signedIn: false },
        ];
        return {
          ...helloData,
          status: 'welcome',
          name: '',
          device: 'pc',
          tools,
          toolsSummary: summarizeToolsLocal(tools),
          topics: pcTopics,
        };
      }
      if (route === 'setup') {
        return {
          tools: [
            { id: 'codex', name: 'Codex', installed: true, signedIn: true },
            { id: 'claude', name: 'Claude Code', installed: true, signedIn: false },
            { id: 'agy', name: 'Antigravity', installed: false, command: 'curl.exe ...' },
          ],
          git: true,
        };
      }
      if (route === 'logins') return { accounts: [{ id: 'a1', tool: 'codex', label: 'sam', source: 'orca' }], pending: [] };
      if (route === 'logins/adopt') return { orcaOpen: false, note: 'Moves into Crew', accounts: [{ id: 'a1', label: 'sam', bytes: 1_000_000, can: true, moved: false }] };
      return {};
    },
    post: async (route, body) => {
      posts.push([route, body]);
      return {};
    },
  });

  view.start({ replay: false });
  await tick();
  await tick();

  let root = view();
  assert.match(root.text, /Hi, I'm Alfred\. I look after your crew\./);
  assert.ok(root.find('Skip'));

  const input = root.findInput();
  input.value = 'Alex';
  await root.find('Keep going').onclick();
  await tick();
  assert.equal(savedName, 'Alex');

  root = view();
  assert.match(root.text, /I found Codex and Claude\. Claude isn't signed in yet\. Antigravity is missing, want it\?/);
  assert.ok(root.find('Install it'));
  assert.ok(root.find('Sign in'));
  assert.ok(root.find('Move'));

  // Topics on PC alone never include rooms or agents' browser.
  await root.find('What can Crew do?').onclick();
  root = view();
  assert.equal(root.find('Rooms and the living board'), undefined);
  assert.doesNotMatch(root.text.toLowerCase(), /\broom\b|\bbrowser\b/);
  assert.ok(root.find("That's enough, let's start"));

  // Tap a topic, then finish with "Tell me what you want to make" in the field.
  await root.find('Asking before anything risky').onclick();
  root = view();
  assert.match(root.text, /never cut short/);
  assert.ok(root.find('Show me'));

  await root.find("That's enough, let's start").onclick();
  root = view();
  await root.find('Tell me what you want to make').onclick();
  assert.deepEqual(finished, { skip: false, prefill: 'Tell me what you want to make', target: null });
  assert.ok(posts.some(([r, b]) => r === 'welcome' && b.do === 'complete'));
  assert.equal(openedTarget, null);
});
