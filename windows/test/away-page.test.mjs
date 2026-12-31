// Stand-in DOM tests for the Windows alone "Use it away from home" page in web/pc.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';

class Node {
  constructor(tag) {
    Object.assign(this, { tag, kids: [], className: '', events: {}, value: '' });
  }
  append(...kids) {
    this.kids.push(...kids);
  }
  replaceChildren(...kids) {
    this.kids = kids;
  }
  setAttribute() {}
  addEventListener(name, fn) {
    this.events[name] = fn;
  }
  add(o) {
    this.kids.push(o);
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.events.close?.();
  }
  remove() {}
  get text() {
    return this.kids.map((k) => (typeof k === 'string' ? k : k.text)).join(' ');
  }
  find(label) {
    if ((this.tag === 'button' || this.tag === 'a') && this.text === label) return this;
    for (const k of this.kids) if (typeof k !== 'string') {
      const found = k.find(label);
      if (found) return found;
    }
  }
}

const body = new Node('body');
globalThis.document = { body, createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t), querySelector: () => new Node('div') };
const { AWAY_DISCLAIMER, openAway, away } = await import('../../web/pc.mjs');

const hasForbiddenWords = (text) => /\b(VPN|tailnet|IP)\b/i.test(String(text || ''));
const base = {
  disclaimer: AWAY_DISCLAIMER,
  computerLink: 'https://tailscale.com/download',
  phoneLinks: {
    ios: 'https://apps.apple.com/app/tailscale/id1470499037',
    android: 'https://play.google.com/store/apps/details?id=com.tailscale.ipn',
  },
};

test('Windows away page shows Get Tailscale when missing, Open Tailscale when installed, and Works when verified', async () => {
  let state = { ...base, state: 'missing', installed: false, signedIn: false, running: false, canLearn: false, works: false, message: 'Tailscale is not installed on this computer yet.' };
  let opened = 0;
  const box = openAway({
    get: async () => state,
    post: async (route) => {
      if (route === 'pc/away/open') opened++;
      return { opened: true };
    },
  });
  await tick();
  assert.ok(box.find('Get Tailscale'));
  assert.equal(box.find('Get Tailscale').href, 'https://tailscale.com/download');
  assert.ok(box.find('App Store'));
  assert.ok(box.find('Play Store'));
  assert.match(box.text, /Sign in with the same account as on your computer/);
  assert.ok(box.text.includes(AWAY_DISCLAIMER));
  assert.equal(hasForbiddenWords(box.text), false);

  state = { ...base, state: 'off', installed: true, signedIn: true, running: false, canLearn: false, works: false, message: 'Tailscale is switched off on this computer. Open Tailscale and switch it on.' };
  await box.find('Check again').onclick();
  await tick();
  const openBtn = box.find('Open Tailscale');
  assert.ok(openBtn);
  await openBtn.onclick();
  assert.equal(opened, 1);
  assert.match(box.text, /switched off/);
  assert.equal(hasForbiddenWords(box.text), false);

  state = { ...base, state: 'on', installed: true, signedIn: true, running: true, canLearn: true, works: false, message: 'Turn on Tailscale on your phone.' };
  await box.find('Check again').onclick();
  await tick();
  assert.match(box.text, /✓ On this PC/);
  assert.equal(hasForbiddenWords(box.text), false);

  state = { ...base, state: 'on', installed: true, signedIn: true, running: true, canLearn: true, works: true, message: 'Works away from home' };
  await box.find('Check again').onclick();
  await tick();
  assert.match(box.text, /Works away from home/);
  assert.match(box.text, /✓ Check both sides/);
  assert.equal(hasForbiddenWords(box.text), false);

  state = { ...base, state: 'on', installed: true, signedIn: true, running: true, canLearn: false, works: false, message: 'Could not verify this computer’s address.' };
  await box.find('Check again').onclick();
  await tick();
  assert.match(box.text, /Show a new pairing code/);
  assert.equal(hasForbiddenWords(box.text), false);
  box.close();
});

test('Windows Devices card summarizes away status cleanly', async () => {
  const view = away({
    get: async () => ({ ...base, state: 'on', installed: true, works: true, message: 'Works away from home' }),
    post: async () => ({}),
    redraw: () => {},
  });
  view();
  await tick();
  const wrap = new Node('div');
  wrap.append(...view().filter(Boolean));
  assert.match(wrap.text, /Use it away from home/);
  assert.match(wrap.text, /Works away from home/);
  assert.equal(hasForbiddenWords(wrap.text), false);
});
