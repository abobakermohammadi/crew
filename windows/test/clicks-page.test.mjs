// The two clicks' page on a lone PC, drawn on a small stand-in for the browser's DOM.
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
    if (this.tag === 'button' && this.text === label) return this;
    for (const k of this.kids) if (typeof k !== 'string') {
      const found = k.find(label);
      if (found) return found;
    }
  }
}
const body = new Node('body');
globalThis.document = { body, createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t), querySelector: () => new Node('div') };
globalThis.Option = class extends Node {
  constructor(name) {
    super('option');
    this.kids = [name];
  }
};
const { sharing, clicks } = await import('../../web/pc.mjs');
const press = async (box, label) => {
  const b = box.find(label);
  assert.ok(b, label + ' in: ' + box.text);
  await b.onclick();
  await tick();
};

test('sharing looks first and pushes only on Share; a refusal offers Try again', async () => {
  const asked = [];
  let refuse = true;
  const post = async (route, what) => {
    asked.push(what.do);
    if (what.do === 'look') return { account: 'octo', name: 'notes', branch: 'main', exists: false, files: 2, uncommitted: 1 };
    if (refuse) throw Error('The push was refused.');
    return { url: 'https://example.invalid/octo/notes' };
  };
  const box = sharing({ post }, { project: 'p' });
  await tick();
  assert.deepEqual(asked, ['look']);
  assert.match(box.text, /octo.*Private.*2 files from main.*1 not committed/s);
  await press(box, 'Share');
  assert.match(box.text, /The push was refused/);
  await press(box, 'Try again');
  assert.deepEqual(asked, ['look', 'share', 'look']);
  refuse = false;
  await press(box, 'Share');
  assert.match(box.text, /Shared.*example\.invalid/s);
  box.close();
});

test('the Android card counts the steps and opens its chat', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let opened;
  const view = clicks({ get: async () => ({ state: 'building', step: 2, of: 40, name: 'crew-android', agent: 'A1', started: true }),
    post: async () => {}, redraw: () => {}, visible: () => false, projects: () => [{ id: 'p', name: 'notes' }], open: (chat) => (opened = chat) });
  view();
  await tick();
  const box = new Node('div');
  box.append(...view().filter(Boolean));
  assert.match(box.text, /Step 3 of 40/);
  assert.match(box.text, /notes\s+Share to my GitHub/);
  await press(box, 'Open the chat');
  assert.equal(opened, 'A1');
});
