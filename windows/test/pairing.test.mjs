import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairing } from '../install.mjs';
import { windowsPair } from '../protect.mjs';
import { pairingLink } from '../../gateway/pair.mjs';

const made = { token: 'o'.repeat(43), fp: 'ab'.repeat(32), port: 3300, name: 'Studio', addresses: { lan: ['192.168.0.2'], tailscale: [] } };
const one = pairingLink({ ...made, scheme: 'crew-windows', machine: 'm'.repeat(43) });
const asks = (...lines) => async () => lines.shift() ?? '';

test('one line gives the app and the helper their own keys; the old two lines still work', async () => {
  const both = windowsPair(one, { computer: 'PC' });
  assert.equal(both.owner.token, 'o'.repeat(43));
  assert.equal(both.machine.token, 'm'.repeat(43));
  assert.deepEqual(await pairing(asks(one), { computer: 'PC' }), both);
  const app = pairingLink(made), helper = pairingLink({ ...made, token: 'm'.repeat(43), scheme: 'crew-machine' });
  for (const lines of [[app, helper], [helper, app]]) {
    const got = await pairing(asks(...lines), { computer: 'PC' });
    assert.equal(got.machine.token, 'm'.repeat(43));
    assert.equal(got.owner.token, 'o'.repeat(43));
  }
  const said = [];
  assert.equal((await pairing(asks('nonsense', one), { computer: 'PC', say: (s) => said.push(s) })).owner.fp, made.fp);
  assert.equal(said.length, 1);
  await assert.rejects(pairing(asks('a', 'b', 'c'), { say: () => {} }), /could not be read/);
  assert.throws(() => windowsPair(app), /copy it again/);
});
