import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { deniedPath } from '../deny.mjs';
import { createKey, createLocker, importKey } from '../locker.mjs';
import { loadKey, parseKey } from '../key.mjs';
import { CHAT, fakeTelegram, TOKEN } from './fake-telegram.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'locker-test-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dir = () => {
  const d = path.join(tmp, `d${n++}`);
  fs.mkdirSync(d);
  return d;
};
const file = (d, name, data) => (fs.writeFileSync(path.join(d, name), data), path.join(d, name));
const PIECE = 1000;
const DATA = crypto.randomBytes(PIECE * 4 + 321);

async function world(extra = {}) {
  const d = dir();
  const tg = await fakeTelegram(path.join(d, 'telegram'));
  const keyFile = path.join(d, 'key');
  const keyText = createKey(keyFile);
  const waits = [];
  const laptop = (name, more = {}) => createLocker({
    token: TOKEN, chat: CHAT, keyFile, indexDir: path.join(d, 'index'), stateDir: path.join(d, `state-${name}`), apiBase: tg.url,
    pieceSize: PIECE, gapMs: 0, retryMs: 1, sleep: async (ms) => waits.push(ms), ...extra, ...more,
  });
  return { d, tg, keyFile, keyText, waits, mac: laptop('mac'), laptop };
}
const entryPath = (w, id) => path.join(w.d, 'index', `${id}.clk`);

test('stores, lists, fetches and forgets; nothing readable leaves or lands in the index', async () => {
  const w = await world();
  const source = file(w.d, 'holiday-secretname.mp4', DATA);
  const { id } = await w.mac.put(source, { kind: 'video' });
  assert.equal(w.tg.uploads, 5);
  for (const f of [...w.tg.files.values(), entryPath(w, id)]) {
    const bytes = fs.readFileSync(f);
    assert.ok(!bytes.includes('secretname') && !bytes.includes('video') && !bytes.includes(DATA.subarray(0, 32)));
  }
  assert.ok(fs.readFileSync(entryPath(w, id)).subarray(0, 8).includes(0), 'git must see the entry as binary');
  assert.deepEqual(w.mac.list().map((x) => [x.name, x.kind, x.size]), [['holiday-secretname.mp4', 'video', DATA.length]]);
  const out = path.join(w.d, 'out', 'copy.mp4');
  await w.mac.get(id, { to: out });
  assert.ok(fs.readFileSync(out).equals(DATA));
  assert.ok((await w.mac.get(id)).equals(DATA));
  await assert.rejects(w.mac.get(id, { to: source }), { code: 'EXISTS' });
  assert.equal((await w.mac.put(source, { kind: 'video' })).existed, true);
  assert.equal(w.tg.uploads, 5);

  for (const size of [0, PIECE, PIECE * 2]) {
    const small = await w.mac.put(DATA.subarray(0, size), { kind: 'note', name: `n${size}` });
    assert.ok((await w.mac.get(small.id)).equals(DATA.subarray(0, size)), String(size));
  }
  assert.deepEqual(await w.mac.forget(id), { ok: true, piecesLeft: 0 });
  assert.equal(w.tg.calls.filter((c) => c === 'deleteMessage').length, 5);
  assert.ok(fs.readFileSync(source).equals(DATA), 'the original is untouched');
  await assert.rejects(w.mac.get(id), { code: 'NOT_FOUND' });
  await assert.rejects(w.mac.get('../../etc/passwd'), { code: 'NOT_FOUND' });
  await w.tg.close();
});

test('tampered, swapped, missing and cut pieces are all refused, and no half file is left', async () => {
  const w = await world();
  const { id } = await w.mac.put(DATA, { name: 'a.bin' });
  const other = await w.mac.put(Buffer.from(DATA).reverse(), { name: 'b.bin' });
  const [p1, p2, , , , q1] = [...w.tg.files.values()];
  const keep = [p1, p2].map((f) => fs.readFileSync(f));
  const out = path.join(w.d, 'x.bin');
  const refused = async (code) => {
    await assert.rejects(w.mac.get(id, { to: out }), { code });
    await assert.rejects(w.mac.get(id), { code });
    assert.deepEqual(fs.readdirSync(w.d).filter((f) => f.startsWith('x.bin') && !(code === 'MISSING' && f.endsWith('.locker-part'))), []);
    fs.writeFileSync(p1, keep[0]);
    fs.writeFileSync(p2, keep[1]);
  };
  for (const at of [0, 5, 20, keep[0].length - 1]) {
    const bad = Buffer.from(keep[0]);
    bad[at] ^= 1;
    fs.writeFileSync(p1, bad);
    await refused('TAMPERED');
  }
  fs.writeFileSync(p1, keep[1]); // swapped places
  fs.writeFileSync(p2, keep[0]);
  await refused('TAMPERED');
  fs.writeFileSync(p1, fs.readFileSync(q1)); // same place in another file
  await refused('TAMPERED');
  fs.writeFileSync(p2, keep[1].subarray(0, keep[1].length - 1));
  await refused('TAMPERED');
  fs.rmSync(p2);
  await refused('MISSING');

  // The index: a flipped bit, or one entry renamed onto another.
  const good = fs.readFileSync(entryPath(w, id));
  const bad = Buffer.from(good);
  bad[30] ^= 1;
  fs.writeFileSync(entryPath(w, id), bad);
  await assert.rejects(w.mac.get(id), { code: 'DAMAGED' });
  fs.writeFileSync(entryPath(w, id), fs.readFileSync(entryPath(w, other.id)));
  await assert.rejects(w.mac.get(id), { code: 'DAMAGED' });
  assert.deepEqual(w.mac.list().find((x) => x.id === id), { id, broken: 'DAMAGED' });
  await w.tg.close();
});

test('two laptops share one index; the wrong key opens nothing; the key is made once and typos are caught', async () => {
  const w = await world();
  const second = path.join(w.d, 'key2');
  importKey(w.keyText, second);
  const pc = w.laptop('pc', { keyFile: second });
  const [a, b] = await Promise.all([w.mac.put(DATA, { name: 'same.bin' }), pc.put(Buffer.from('from the pc'), { name: 'pc.txt' })]);
  assert.equal(fs.readdirSync(path.join(w.d, 'index')).length, 2);
  assert.ok((await pc.get(a.id)).equals(DATA));
  assert.equal(String(await w.mac.get(b.id)), 'from the pc');

  const stranger = path.join(w.d, 'key3');
  createKey(stranger);
  const other = w.laptop('other', { keyFile: stranger });
  assert.deepEqual(other.list().map((x) => x.broken), ['WRONG_KEY', 'WRONG_KEY']);
  await assert.rejects(other.get(a.id), { code: 'WRONG_KEY' });

  if (process.platform !== 'win32') assert.equal(fs.statSync(w.keyFile).mode & 0o777, 0o600);
  assert.throws(() => createKey(w.keyFile), { code: 'KEY_EXISTS' });
  assert.equal(loadKey(w.keyFile).length, 32);
  const typo = w.keyText.replace(/.(?=:[0-9a-f]{6}$)/, (c) => (c === 'A' ? 'Q' : 'A'));
  for (const bad of [typo, w.keyText.slice(0, -3), 'hello']) assert.throws(() => parseKey(bad), { code: 'BAD_KEY' });
  assert.throws(() => w.laptop('none', { keyFile: path.join(w.d, 'nokey') }), { code: 'NO_KEY' });
  await w.tg.close();
});

test('429 waits as told; broken uploads and downloads resume; errors never carry the token', async () => {
  const w = await world();
  w.tg.faults.push({ method: 'sendDocument', times: 2, kind: 'reply', status: 429, parameters: { retry_after: 7 } });
  w.tg.faults.push({ method: 'sendDocument', times: 1, skip: 1, kind: 'drop' });
  w.tg.faults.push({ method: 'sendDocument', times: 1, kind: 'reply', status: 502 });
  const first = await w.mac.put(DATA, { name: 'a.bin' });
  assert.deepEqual(w.waits.filter((ms) => ms === 7500).length, 2);
  assert.ok((await w.mac.get(first.id)).equals(DATA));

  // A break that outlasts the retries: the next put sends only what is missing.
  const source = file(w.d, 'long.bin', crypto.randomBytes(PIECE * 5));
  w.tg.faults.push({ method: 'sendDocument', times: 100, skip: 3, kind: 'drop' });
  await assert.rejects(w.mac.put(source), (e) => e.code === 'NETWORK' && !inspect(e, { depth: 9 }).includes('FAKE-token'));
  const sent = w.tg.uploads;
  w.tg.faults.length = 0;
  const done = await w.laptop('mac').put(source);
  assert.equal(w.tg.uploads - sent, 2);
  assert.deepEqual(fs.readdirSync(path.join(w.d, 'state-mac')), []);

  // The same for a download.
  const out = path.join(w.d, 'long.out');
  w.tg.faults.push({ method: 'download', times: 100, skip: 2, kind: 'cut' });
  await assert.rejects(w.mac.get(done.id, { to: out }), { code: 'NETWORK' });
  assert.ok(!fs.existsSync(out));
  w.tg.faults.length = 0;
  const before = w.tg.calls.filter((c) => c === 'download').length;
  await w.mac.get(done.id, { to: out });
  assert.equal(w.tg.calls.filter((c) => c === 'download').length - before, 3);
  assert.ok(fs.readFileSync(out).equals(fs.readFileSync(source)));
  assert.deepEqual(fs.readdirSync(w.d).filter((f) => f.endsWith('.locker-part')), []);

  // A refusal is not retried, and the server echoing the URL back is scrubbed.
  w.tg.calls.length = 0;
  w.tg.faults.push({ method: 'sendDocument', times: 9, kind: 'reply', status: 400 });
  await assert.rejects(w.mac.put(Buffer.from('z'), { name: 'z' }), (e) => e.code === 'TELEGRAM' && e.message.includes('[token]') && !inspect(e).includes('FAKE-token'));
  assert.equal(w.tg.calls.length, 1);
  assert.ok(!inspect(w.mac, { depth: 9, showHidden: true }).includes('FAKE-token'));
  assert.throws(() => w.laptop('bad', { apiBase: 'http://example.com' }), { code: 'BAD_API' });
  assert.throws(() => w.laptop('bad', { token: 'secret\nvalue' }), (e) => e.code === 'BAD_TOKEN' && !e.message.includes('secret'));
  await w.tg.close();
});

test('secrets are refused by path, link and content, before anything is sent', async () => {
  const w = await world();
  for (const p of ['.env', 'a/.env.local', 'prod.env', 'k.pem', 'AuthKey_X.p8', 'id_ed25519', '/Users/x/.config/crew/token', 'C:\\Users\\x\\.ssh\\config', 'login.keychain-db',
    'C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\History', 'credentials.json', '.npmrc', 'secret.key.', '.ENV', 'machine-token']) assert.ok(deniedPath(p), p);
  for (const p of ['video.mp4', 'environment.md', 'keynote.mov', 'design-tokens.json', 'notes/monkey.txt']) assert.ok(!deniedPath(p), p);
  await assert.rejects(w.mac.put(file(w.d, '.env', 'A=1')), { code: 'DENIED' });
  await assert.rejects(w.mac.put(Buffer.from('x'), { name: 'server.pem' }), { code: 'DENIED' });
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(w.d, '.env'), path.join(w.d, 'innocent.txt'));
    await assert.rejects(w.mac.put(path.join(w.d, 'innocent.txt')), { code: 'DENIED' });
  }
  const late = Buffer.concat([Buffer.alloc(512 * 1024 - 10, 'a'), Buffer.from('-----BEGIN RSA PRIVATE KEY-----\nabc')]); // across two reads
  for (const data of [late, Buffer.from(`key=ghp_${'a'.repeat(36)}`), Buffer.from(w.keyText)]) await assert.rejects(w.mac.put(data, { name: 'notes.txt' }), { code: 'DENIED' });
  assert.equal(w.tg.uploads, 0);
  await w.tg.close();
});

test('a large file goes up and down in 19 MB pieces using little memory', async () => {
  const d = dir();
  const tg = await fakeTelegram(path.join(d, 'telegram'));
  const keyFile = path.join(d, 'key');
  createKey(keyFile);
  const size = Number(process.env.LOCKER_BIG_MB || 200) * 1024 * 1024;
  const from = path.join(d, 'big.mp4');
  fs.closeSync(fs.openSync(from, 'w'));
  fs.truncateSync(from, size);
  const to = path.join(d, 'big.out');
  const options = { from, to, locker: { token: TOKEN, chat: CHAT, keyFile, indexDir: path.join(d, 'index'), stateDir: path.join(d, 'state'), apiBase: tg.url } };
  const child = fileURLToPath(new URL('./child-big.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ['--max-old-space-size=64', child, JSON.stringify(options)]);
  const { peakMb } = JSON.parse(stdout);
  assert.equal(tg.uploads, Math.ceil(size / (19 * 1024 * 1024)));
  assert.ok([...tg.files.values()].every((f) => fs.statSync(f).size <= 20_000_000));
  assert.equal(fs.statSync(to).size, size);
  assert.ok(peakMb < 160, `peak ${peakMb.toFixed(0)} MB`);
  console.log(`# ${size / 1048576} MB file, peak memory ${peakMb.toFixed(0)} MB`);
  await tg.close();
  fs.rmSync(d, { recursive: true, force: true });
});
