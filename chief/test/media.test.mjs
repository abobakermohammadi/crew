import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { checkUrl, fetchPublic, guardProxy, isPublic, publicLookup } from '../media/net.mjs';
import { captionText, createMedia } from '../media/media.mjs';
import { checkVerdict } from '../media/verdict.mjs';
import { chief, config, tmp } from './helpers.mjs';

test('only public http(s) links', () => {
  for (const bad of ['file:///etc/passwd', 'ftp://a.com/x', 'http://localhost:3300', 'http://127.0.0.1', 'http://2130706433', 'http://0x7f.1', 'http://10.1.2.3', 'http://192.168.0.1',
    'http://169.254.169.254/latest', 'http://[::1]/', 'http://[fe80::1]/', 'http://[fc00::1]/', 'http://[::ffff:127.0.0.1]/', 'http://mac.local', 'http://router', 'http://user:pw@example.com', 'http://100.100.1.1', 'http://localhost./x', 'nonsense'])
    assert.throws(() => checkUrl(bad), bad);
  assert.equal(checkUrl('https://www.youtube.com/watch?v=1').hostname, 'www.youtube.com');
  assert.ok(isPublic('1.1.1.1') && isPublic('2606:4700::1111') && !isPublic('64:ff9b::7f00:1'));
});

test('a name that resolves to a private address is refused', (t, done) => {
  publicLookup((h, o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]))('evil.example', {}, (e) => {
    assert.equal(e.code, 'EPRIVATE');
    done();
  });
});

test('a redirect to a private address is refused', async () => {
  const request = (url, options, respond) => ({ on() {}, end() {
    const res = new PassThrough();
    res.statusCode = 302;
    res.headers = { location: 'http://169.254.169.254/latest/meta-data' };
    respond(res);
  } });
  await assert.rejects(fetchPublic('https://example.com/a', { request }), /not public/);
});

test('the download proxy refuses private targets', async () => {
  const proxy = await guardProxy();
  const port = Number(new URL(proxy.url).port);
  const ask = (line) => new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`${line}\r\nHost: x\r\nConnection: close\r\n\r\n`));
    s.once('data', (d) => (resolve(String(d).split('\r\n')[0]), s.destroy()));
  });
  assert.match(await ask('CONNECT 127.0.0.1:3300 HTTP/1.1'), /403/);
  assert.match(await ask('CONNECT localhost:22 HTTP/1.1'), /403/);
  assert.match(await ask('GET http://192.168.1.1/admin HTTP/1.1'), /403/);
  await proxy.close();
});

/** A stand-in for yt-dlp: writes captions, then a "video". */
function fakeYtdlp(big = false) {
  const file = path.join(tmp(), 'yt-dlp');
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('fs'), a = process.argv;
if (!a.includes('--proxy') || !a.includes('--ignore-config') || a.at(-2) !== '--') process.exit(2);
if (a.includes('--skip-download')) {
  fs.writeFileSync('item.en.vtt', 'WEBVTT\\n\\n00:00.000 --> 00:01.000\\nbook classes <c>online</c>\\n\\n00:01.000 --> 00:02.000\\nbook classes online\\n');
  console.log(JSON.stringify({ title: 'Gym idea', uploader: 'x', duration: 42 }));
} else {
  fs.writeFileSync('item.mp4', Buffer.alloc(${big ? 5000 : 10}));
  ${big ? 'setTimeout(() => {}, 5000);' : ''}
}
`, { mode: 0o755 });
  return file;
}
// Its own temp folder, so other test files cannot disturb the count.
process.env.TMPDIR = tmp();
const leftovers = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('chief-media-')).length;

test('a video: captions, verdict, buttons, journal, and nothing left behind', async () => {
  const before = leftovers();
  const verdict = { what: 'A booking idea.', fits: [{ business: 'Dojo', why: 'classes' }], try: 'add a button', note: '' };
  const { c, claude } = chief({ tools: { 'yt-dlp': fakeYtdlp() }, say: JSON.stringify(verdict) });
  await c.say('https://www.youtube.com/watch?v=abc');
  assert.ok(claude.calls[0].prompt.includes('book classes online'));
  const card = await c.last();
  assert.match(card.text, /Fits dojo: classes/);
  assert.deepEqual(card.actions.map((a) => a.label), ['give it to dojo', 'save idea', 'no, because…']);
  assert.deepEqual(c.journal().map((j) => j.text), ['Watched your video (0:42)', 'Checked it against dojo']);
  await c.actions.run(card.actions[2].id);
  await c.say('we already have that');
  assert.match((await c.last()).text, /remember why/);
  assert.equal(leftovers(), before);
});

test('over the size cap it stops and cleans up', async () => {
  const before = leftovers();
  const conf = config({ mediaBytes: 2000 });
  const media = createMedia({ config: conf, tools: { 'yt-dlp': fakeYtdlp(true) } });
  const got = await media.with({ url: 'https://example.com/v' }, () => {}, async (g) => g);
  assert.equal(got.images.length, 0);
  const local = path.join(tmp(), 'big.mp4');
  fs.writeFileSync(local, Buffer.alloc(3000));
  await assert.rejects(media.with({ file: local, type: 'video' }, () => {}, async () => {}), /size limit/);
  assert.equal(leftovers(), before);
});

test('helpers: captions and the verdict shape', () => {
  assert.equal(captionText('WEBVTT\n\n1\n00:00.0 --> 00:01.0\nhi\n'), 'hi');
  assert.equal(checkVerdict('nope', []), null);
  assert.deepEqual(checkVerdict('```json\n{"what":"x","fits":"all","send":"now"}\n```', ['dojo']), { what: 'x', fits: [], try: '', note: '' });
});
