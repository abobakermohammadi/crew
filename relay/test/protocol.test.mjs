import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  MAX_FRAME_BYTES,
  createSession,
  exchangePublic,
  exportDeviceKey,
  exportIdentity,
  formatPlaceFragment,
  isAllowedRelayUrl,
  newChallenge,
  newDeviceKey,
  newExchangeKey,
  newIdentityKey,
  parsePlaceFragment,
  publicFingerprint,
  randomNonce,
  relayWsUrl,
  signChallenge,
  signDeviceProof,
  signHandshake,
  verifyDeviceProof,
  verifyHandshake,
} from '../protocol.mjs';

async function pair() {
  const computer = await newExchangeKey();
  const phone = await newExchangeKey();
  const input = {
    computerIdentity: 'ab'.repeat(32),
    computerKey: await exchangePublic(computer.publicKey),
    phoneKey: await exchangePublic(phone.publicKey),
    computerNonce: randomNonce(),
    phoneNonce: randomNonce(),
  };
  return {
    input,
    computer,
    phone,
    a: await createSession({ ...input, role: 'computer', privateKey: computer.privateKey }),
    b: await createSession({ ...input, role: 'phone', privateKey: phone.privateKey }),
  };
}

test('web/protocol.mjs stays byte-for-byte identical to relay/protocol.mjs', () => {
  assert.equal(fs.readFileSync('web/protocol.mjs', 'utf8'), fs.readFileSync('relay/protocol.mjs', 'utf8'));
});

test('both sides agree and communicate in each direction', async () => {
  const { a, b } = await pair();
  assert.match(a.code, /^\d{6}$/);
  assert.equal(a.code, b.code);
  assert.equal(a.commitment, b.commitment);
  assert.equal(a.matches(b), true);
  assert.deepEqual(await b.open(await a.seal({ hello: 'world' })), { hello: 'world' });
  assert.deepEqual(await a.open(await b.seal({ ok: true })), { ok: true });
});

test('replays, out of order frames, tampering and reflections fail', async () => {
  const { a, b } = await pair();
  const one = await a.seal({ n: 1 });
  const two = await a.seal({ n: 2 });
  await assert.rejects(b.open(two));
  await assert.rejects(a.open(one));
  await assert.rejects(b.open({ ...one, ciphertext: (one.ciphertext[0] === '0' ? '1' : '0') + one.ciphertext.slice(1) }));
  assert.deepEqual(await b.open(one), { n: 1 });
  await assert.rejects(b.open(one));
  assert.deepEqual(await b.open(two), { n: 2 });
});

test('wrong keys, another place and reconnect do not authenticate old frames', async () => {
  const first = await pair();
  const second = await pair();
  const frame = await first.a.seal('private');
  await assert.rejects(second.b.open(frame));
  const otherPlace = await createSession({ ...first.input, computerIdentity: 'cd'.repeat(32), role: 'phone', privateKey: first.phone.privateKey });
  await assert.rejects(otherPlace.open(frame));
  assert.notEqual(first.a.commitment, otherPlace.commitment);
});

test('dishonest relay swapping keys produces different digits and commitment', async () => {
  async function fixedKey(n) {
    const raw = Buffer.alloc(32); raw[31] = n;
    const ec = crypto.createECDH('prime256v1');
    ec.setPrivateKey(raw);
    const pub = ec.getPublicKey();
    const base = { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') };
    return {
      publicKey: await crypto.webcrypto.subtle.importKey('jwk', base, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
      privateKey: await crypto.webcrypto.subtle.importKey('jwk', { ...base, d: raw.toString('base64url') }, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
    };
  }
  const computer = await fixedKey(1);
  const phone = await fixedKey(2);
  const attacker = await fixedKey(3);
  const input = { computerIdentity: 'ab'.repeat(32), computerKey: await exchangePublic(computer.publicKey), phoneKey: await exchangePublic(phone.publicKey), computerNonce: '11'.repeat(32), phoneNonce: '22'.repeat(32) };
  const replacement = await exchangePublic(attacker.publicKey);
  const left = await createSession({ ...input, phoneKey: replacement, role: 'computer', privateKey: computer.privateKey });
  const right = await createSession({ ...input, computerKey: replacement, role: 'phone', privateKey: phone.privateKey });
  assert.notEqual(left.commitment, right.commitment);
  assert.notEqual(left.code, right.code);
  assert.equal(left.matches(right), false);
});

test('Ed25519 handshake signing rejects swapped ephemeral keys', async () => {
  const id = await newIdentityKey();
  const identity = await exportIdentity(id.publicKey);
  const c = await newExchangeKey();
  const p = await newExchangeKey();
  const attacker = await newExchangeKey();
  const fields = {
    identity,
    computerKey: await exchangePublic(c.publicKey),
    computerNonce: randomNonce(),
    phoneKey: await exchangePublic(p.publicKey),
    phoneNonce: randomNonce(),
  };
  const sig = await signHandshake(id.privateKey, fields);
  assert.equal(await verifyHandshake(fields, sig), true);
  assert.equal(await verifyHandshake({ ...fields, computerKey: await exchangePublic(attacker.publicKey) }, sig), false);
  assert.equal(await verifyHandshake({ ...fields, phoneKey: await exchangePublic(attacker.publicKey) }, sig), false);
});

test('device proofs bind purpose and commitment', async () => {
  const dev = await newDeviceKey();
  const pub = await exportDeviceKey(dev.publicKey);
  const commitment = '11'.repeat(32);
  const sig = await signDeviceProof(dev.privateKey, 'pair', commitment);
  assert.equal(await verifyDeviceProof(pub, 'pair', commitment, sig), true);
  assert.equal(await verifyDeviceProof(pub, 'resume', commitment, sig), false);
  assert.equal(await verifyDeviceProof(pub, 'pair', '22'.repeat(32), sig), false);
  const other = await newDeviceKey();
  assert.equal(await verifyDeviceProof(await exportDeviceKey(other.publicKey), 'pair', commitment, sig), false);
});

test('fragment and relay URL helpers enforce strict rules', async () => {
  const place = 'aa'.repeat(32);
  const frag = formatPlaceFragment({ place, fingerprint: place });
  assert.deepEqual(parsePlaceFragment(frag), { place, fingerprint: place });
  assert.deepEqual(parsePlaceFragment(frag + '&tgWebAppData=' + 'a'.repeat(2000)), { place, fingerprint: place });
  assert.equal(parsePlaceFragment(frag + '&p=' + place), null);
  assert.equal(parsePlaceFragment(frag + '&tgWebAppData=' + 'a'.repeat(16384)), null);
  assert.equal(parsePlaceFragment(`#p=${place}&k=${'bb'.repeat(32)}`), null);
  assert.equal(parsePlaceFragment('#p=short&k=short'), null);
  assert.equal(isAllowedRelayUrl('http://relay.example.com'), null);
  assert.equal(isAllowedRelayUrl('https://user:pass@relay.example.com'), null);
  assert.equal(isAllowedRelayUrl('https://relay.example.com/path'), null);
  assert.equal(isAllowedRelayUrl('https://relay.example.com?x=1'), null);
  assert.equal(isAllowedRelayUrl('https://crew-relay.workers.dev/'), 'https://crew-relay.workers.dev');
  assert.equal(relayWsUrl('https://crew-relay.workers.dev', place, 'phone'), `wss://crew-relay.workers.dev/r/${place}?role=phone`);
  assert.throws(() => relayWsUrl('http://127.0.0.1:8080', place, 'phone'));
  assert.equal(relayWsUrl('http://127.0.0.1:8080', place, 'phone', { allowLoopback: true }), `ws://127.0.0.1:8080/r/${place}?role=phone`);
});

test('size and identity values are checked', async () => {
  const { a } = await pair();
  await assert.rejects(a.seal('x'.repeat(MAX_FRAME_BYTES)));
  await assert.rejects(a.open({ v: 1, counter: 1, ciphertext: 'a'.repeat(MAX_FRAME_BYTES) }));
  await assert.rejects(publicFingerprint('short'));
  assert.equal((await publicFingerprint('00'.repeat(32))).length, 64);
});

test('computer challenge proves the key once and expires', async () => {
  const key = await newIdentityKey();
  const identity = await exportIdentity(key.publicKey);
  let now = 100;
  const challenge = newChallenge(identity, { now: () => now });
  const signature = await signChallenge(key.privateKey, identity, challenge.challenge);
  assert.equal(await challenge.verify(signature), true);
  assert.equal(await challenge.verify(signature), false);
  const next = newChallenge(identity, { now: () => now });
  assert.equal(await next.verify(signature), false);
  const expired = newChallenge(identity, { now: () => now });
  const expiredSignature = await signChallenge(key.privateKey, identity, expired.challenge);
  now += 30000;
  assert.equal(await expired.verify(expiredSignature), false);
});
