import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from '../actions.mjs';
import { createAttachments } from '../attach.mjs';
import { createPictures } from '../pictures.mjs';
import { createQueue } from '../queue.mjs';
import { Failure } from '../errors.mjs';

const agent = 'local', id = 'request-now-1';
const now = { agent, id, now: true };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL+WQAAAABJRU5ErkJggg==';
const picture = { agent, requestId: id, text: '', attachments: [{ name: 'pic.png', data: png }] };

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-now-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t, overrides = {}) {
  const dir = folder(t), calls = [], excluded = [];
  const info = { source: 'deck', tool: 'Claude Code', sessionId: 'session', local: true, run: 'active' };
  const chat = { canSend: true, canStop: true, state: 'working' };
  const actions = createActions({
    dir, queueTimings: { everyMs: 60000 }, attachments: createAttachments(dir),
    state: { info: () => info, agent: () => chat, current() {}, changed() {}, orcaReady() {}, refresh() {}, stoppedRun() {}, startedRun() {} },
    ownerMessages: { exclude: text => excluded.push(text) }, extras: () => ({}),
    deck: { stop: ({ run }) => calls.push(run), send: ({ text }) => { calls.push(text); return { run: 'next' }; } },
    ...overrides,
  });
  t.after(() => actions.queue.close());
  return { ...actions, info, chat, calls, dir, excluded };
}

test('one operation interrupts once with the queued picture and id, even after a lost reply', async t => {
  const { queue, send, calls, dir, excluded } = setup(t);
  await send({ agent, text: 'later', requestId: 'request-later' });
  await send(picture);
  assert.throws(() => queue.change({ ...now, agent: 'wrong' }), /not waiting/);
  const request = { ...now, interrupt: true };
  await queue.change(request);
  assert.deepEqual(await queue.change(request), { ok: true });
  assert.equal((await send(picture)).queued, false);
  const file = path.join(dir, 'attachments', id, '1-pic.png');
  assert.deepEqual(calls, ['active', 'Look at the attached files.\n\nAttached files (open them):\n' + file]);
  assert.equal(fs.readFileSync(file, 'base64'), png);
  assert.deepEqual(excluded, ['Look at the attached files.']);
  assert.deepEqual(queue.of(agent).map(q => q.text), ['later']);
  assert.ok(queue.knows(id));
});

test('steering uses the saved files, never an implicit stop or a fresh send', async t => {
  const steered = [];
  const { queue, send, calls, chat, info } = setup(t, {
    codex: { busy: () => true, steer: async (_, text) => { steered.push(text); return true; } },
  });
  info.tool = 'Codex';
  chat.canSteer = true;
  await send(picture);
  await queue.change(now);
  assert.deepEqual(calls, []);
  assert.equal(steered.length, 1);
  assert.ok(steered[0].endsWith('/' + id + '/1-pic.png'));
  assert.equal(queue.count(agent), 0);
});

test('a stale stop button cannot stop an unowned run or lose the waiting item', async t => {
  const { queue, send, calls, chat } = setup(t);
  await send(picture);
  chat.canStop = false;
  await assert.rejects(queue.change({ ...now, interrupt: true }), /still answering/);
  assert.equal(queue.of(agent)[0].files, 1);
  assert.deepEqual(calls, []);
});

test('timer and buttons share a claim, persisted before delivery, with no automatic replay on restart', async t => {
  const dir = folder(t);
  const calls = [];
  let finish;
  const options = { dir, everyMs: 60000, ready: async () => true, deliver: item => {
    calls.push(item.id);
    return new Promise(resolve => { finish = resolve; });
  } };
  const queue = createQueue(options);
  t.after(() => queue.close());
  queue.add({ agent, id, text: 'one' });
  const timer = queue.tick();
  const manual = queue.change(now);
  assert.throws(() => queue.change(now), /being sent/);
  assert.throws(() => queue.change({ agent, id, remove: true }), /being sent/);
  await timer;
  const restarted = createQueue(options);
  t.after(() => restarted.close());
  assert.equal(restarted.of(agent)[0].uncertain, true);
  await restarted.tick();
  assert.throws(() => restarted.change(now), /Check the chat/);
  finish();
  await manual;
  assert.deepEqual(calls, [id]);
});

test('an ambiguous delivery stays visible and can only be dismissed, including after restart', async t => {
  const dir = folder(t);
  let deliveries = 0;
  const options = { dir, everyMs: 60000, ready: async () => true, deliver: async () => {
    deliveries++;
    throw new Failure(504, 'Lost reply', { ambiguous: true });
  } };
  const queue = createQueue(options);
  queue.add({ agent, id, text: 'one' });
  await assert.rejects(queue.change(now), /Lost reply/);
  queue.close();
  const restarted = createQueue(options);
  t.after(() => restarted.close());
  await restarted.tick();
  assert.equal(restarted.of(agent)[0].uncertain, true);
  assert.throws(() => restarted.change(now), /Check the chat/);
  assert.throws(() => restarted.change({ agent, id, text: 'two' }), /Check the chat/);
  assert.throws(() => restarted.change({ agent, id, remove: true, edit: true }), /Check the chat/);
  restarted.change({ agent, id, remove: true });
  assert.equal(restarted.count(agent), 0);
  assert.equal(deliveries, 1);
});

test('picture previews survive a restart and Change can fetch the exact files without leaking paths', async t => {
  const { queue, send, dir } = setup(t);
  await send({ ...picture, attachments: [...picture.attachments, { name: 'file.txt', data: 'YWJj' }] });
  queue.close();
  const reopened = createQueue({ dir, everyMs: 60000, ready: async () => false });
  t.after(() => reopened.close());
  const pics = createPictures({ dir });
  const [row] = reopened.of(agent, pics.uploadRef);
  assert.equal(row.text, '');
  assert.deepEqual(row.names, ['pic.png', 'file.txt']);
  assert.equal(row.files, 2);
  assert.equal(row.images.length, 1);
  assert.equal(row.images[0].name, row.names[0]);
  assert.equal(JSON.stringify(row).includes(dir), false);
  assert.equal(JSON.stringify(row).includes(png), false);
  assert.equal(pics.picture(row.images[0].id).data.toString('base64'), png);
  assert.throws(() => reopened.attachment('other', id, 0), /not waiting/);
  assert.throws(() => reopened.attachment(agent, id, 2), /not waiting/);
  const folder = path.join(dir, 'attachments', id);
  fs.utimesSync(folder, 0, 0);
  const uploads = createAttachments(dir, request => reopened.waiting(request));
  uploads.sweep();
  assert.equal(reopened.attachment(agent, id, 0).data.toString('base64'), png);
  assert.equal(reopened.attachment(agent, id, 1).data.toString(), 'abc');
  reopened.change({ agent, id, remove: true });
  assert.throws(() => reopened.attachment(agent, id, 0), /not waiting/);
  assert.throws(() => reopened.change(now), /not waiting/);
  assert.ok(reopened.knows(id));
  uploads.sweep();
  assert.equal(fs.existsSync(folder), false);
});

test('a missing or replaced picture cannot redirect Change to another file', async t => {
  const { queue, send, dir } = setup(t);
  await send(picture);
  const file = path.join(dir, 'attachments', id, '1-pic.png');
  fs.unlinkSync(file);
  assert.throws(() => queue.attachment(agent, id, 0), /could not be read/);
  fs.symlinkSync(path.join(dir, 'queue.json'), file);
  assert.throws(() => queue.attachment(agent, id, 0), /could not be read/);
  assert.equal(queue.count(agent), 1);
});

test('a refused queue write cannot send later alongside the retry', async t => {
  const { dir, send, queue, calls, chat, info } = setup(t);
  const temp = path.join(dir, 'queue.json.tmp');
  fs.mkdirSync(temp);
  const message = { agent, requestId: id, text: 'once' };
  await assert.rejects(send(message));
  fs.rmdirSync(temp);
  await send({ ...message, requestId: 'request-retry' });
  chat.state = 'idle';
  delete info.run;
  await queue.tick();
  assert.deepEqual([calls, queue.count(agent)], [['once'], 0]);
});

test('two devices sending while a checkpoint is taken cannot start two writers', async t => {
  let release, entered;
  const blocked = new Promise(resolve => { release = resolve; });
  const taking = new Promise(resolve => { entered = resolve; });
  const { send, chat, info, queue, calls } = setup(t, { checkpoint: async ({text}) => {
    if (text === 'first') { entered(); await blocked; }
  } });
  chat.state = 'idle';
  delete info.run;
  info.cwd = 'project';
  const first = send({ agent, requestId: id, text: 'first' });
  await taking;
  await send({ agent, requestId: 'request-next', text: 'second' });
  await queue.tick();
  release();
  await first;
  assert.deepEqual([calls, queue.of(agent).map(m => m.text)], [['first'], ['second']]);
});

test('direct Codex steering with a file never drops the file', async t => {
  const steered = [];
  const { send, info, chat, queue } = setup(t, {
    codex: { busy: () => true, steer: async (_, text) => { steered.push(text); return true; } },
  });
  info.tool = 'Codex';
  chat.canSteer = true;
  await send({ ...picture, steer: true });
  assert.deepEqual([steered, queue.of(agent).map(m => m.files)], [[], [1]]);
});

test('concurrent sends to a busy chat keep arrival order during the busy check', async t => {
  const { send, queue } = setup(t);
  await Promise.all(['first','second'].map(text => send({ agent, requestId: 'request-' + text, text })));
  assert.deepEqual(queue.of(agent).map(m => m.text), ['first', 'second']);
});

test('a failed head with a waiting tail sleeps until the owner changes it', async t => {
  const interval = t.mock.method(globalThis, 'setInterval');
  const clear = t.mock.method(globalThis, 'clearInterval');
  const q = createQueue({ dir: folder(t), ready: async () => true, deliver: async () => { throw new Failure(400, 'refused'); } });
  t.after(() => q.close());
  q.add({ agent, id, text: 'head' });
  q.add({ agent, id: 'request-tail', text: 'tail' });
  await q.tick();
  assert.ok(clear.mock.calls.some(c => c.arguments[0] === interval.mock.calls[0].result));
  q.change({ agent, id, remove: true });
  assert.equal(interval.mock.calls.length, 2);
});

test('failed changes leave the same queue in memory and on disk', async t => {
  const { dir, send, queue } = setup(t);
  await send({ agent, requestId: id, text: 'original' });
  const temp = path.join(dir, 'queue.json.tmp');
  fs.mkdirSync(temp);
  assert.throws(() => queue.change({ agent, id, text: 'not saved' }));
  assert.equal(queue.of(agent)[0]?.text, 'original');
  assert.throws(() => queue.change({ agent, id, remove: true }));
  assert.equal(queue.of(agent)[0]?.text, 'original');
  fs.rmdirSync(temp);
  queue.change({ agent, id, remove: true });
  assert.equal(queue.count(agent), 0);
});

test('a stale direct Stop and send cannot stop somebody else’s run', async t => {
  const { send, chat, calls, queue } = setup(t);
  chat.canStop = false;
  await send({ agent, requestId: id, text: 'next', interrupt: true });
  assert.deepEqual(calls, []);
  assert.equal(queue.count(agent), 1);
});
