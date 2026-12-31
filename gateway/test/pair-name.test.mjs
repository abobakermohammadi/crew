import test from 'node:test';
import assert from 'node:assert/strict';
import { localNames } from '../config.mjs';
import { pairingLink } from '../pair.mjs';

test('the pairing also holds the name of the Mac, after its addresses', { skip: process.platform !== 'darwin' }, () => {
  assert.deepEqual(localNames(() => 'My-Mac\n'), ['My-Mac.local']);
  assert.deepEqual(localNames(() => 'no good/name'), []);
  assert.deepEqual(localNames(() => { throw Error(); }), []);
  const link = pairingLink({ token: 't', fp: 'f', port: 1, name: 'n', addresses: { lan: ['10.0.0.2'], tailscale: ['100.64.0.1'], names: ['My-Mac.local'] } });
  const { urls } = JSON.parse(Buffer.from(link.split('d=')[1], 'base64url'));
  assert.deepEqual(urls, ['https://10.0.0.2:1', 'https://100.64.0.1:1', 'https://My-Mac.local:1']);
});
