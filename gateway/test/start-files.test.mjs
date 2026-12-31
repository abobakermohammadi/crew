import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAttachments } from '../attach.mjs';

test('new chat file uploads are private, limited and stable on retry', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const uploads = createAttachments(dir);
  const file = { name: '../plan.txt', data: Buffer.from('hello').toString('base64') };
  assert.throws(() => uploads.startFiles([]), /Choose a file/);
  assert.throws(() => uploads.startFiles(Array(5).fill(file)), /at most/);
  const { paths: [saved] } = uploads.startFiles([file]);
  assert.equal(path.basename(saved), '1-plan.txt');
  assert.equal(fs.readFileSync(saved, 'utf8'), 'hello');
  assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
  assert.deepEqual(uploads.startFiles([{ data: file.data, name: file.name }]).paths, [saved]);
});
