// Shared, transport-independent building blocks for relay, gateway, and mini app.
// WebCrypto only (no Node imports). A session is not authorised by these functions:
// the gateway must verify Telegram initData and obtain owner confirmation on the computer.
export const VERSION = 1;
export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_REQUEST_BYTES = 256 * 1024;
export const MAX_FRAMES_PER_DAY = 3000;
export const DAY_MS = 86_400_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const subtle = globalThis.crypto.subtle;
const bytes = (s) => encoder.encode(s);

export const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
export const validHex = (s, n) => typeof s === 'string' && new RegExp(`^[0-9a-f]{${n * 2}}$`).test(s);
export const unhex = (s, n) => {
  if (!validHex(s, n)) throw new Error('Invalid protocol value');
  return Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16));
};
const digest = async (v) => new Uint8Array(await subtle.digest('SHA-256', v));

export async function sha256Hex(text) {
  return hex(await digest(bytes(String(text))));
}

export async function newExchangeKey() {
  return subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
}
export async function exchangePublic(key) {
  return hex(await subtle.exportKey('raw', key));
}

export async function newIdentityKey() {
  return subtle.generateKey('Ed25519', true, ['sign', 'verify']);
}
export async function exportIdentity(publicKey) {
  return hex(await subtle.exportKey('raw', publicKey));
}
export async function publicFingerprint(publicKey) {
  const raw = unhex(publicKey, 32);
  return hex(await digest(raw));
}

// Persistent phone device key (ECDSA P-256 works across browsers, WebViews, and Node).
export async function newDeviceKey() {
  return subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
}
export async function exportDeviceKey(publicKey) {
  return hex(await subtle.exportKey('raw', publicKey));
}
const deviceProofText = (purpose, commitment) => bytes(JSON.stringify(['crew-relay-device', VERSION, purpose, commitment]));
export async function signDeviceProof(privateKey, purpose, commitment) {
  if (purpose !== 'pair' && purpose !== 'resume') throw new Error('Invalid proof purpose');
  unhex(commitment, 32);
  return hex(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, deviceProofText(purpose, commitment)));
}
export async function verifyDeviceProof(deviceKeyHex, purpose, commitment, signatureHex) {
  if (purpose !== 'pair' && purpose !== 'resume') return false;
  if (!validHex(deviceKeyHex, 65) || !validHex(commitment, 32) || !validHex(signatureHex, 64)) return false;
  try {
    const key = await subtle.importKey('raw', unhex(deviceKeyHex, 65), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unhex(signatureHex, 64), deviceProofText(purpose, commitment));
  } catch {
    return false;
  }
}

export function randomNonce() {
  return hex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

// Menu button URL fragment: keeps place and fingerprint out of HTTP request paths and logs.
export function formatPlaceFragment({ place, fingerprint }) {
  unhex(place, 32);
  unhex(fingerprint, 32);
  return `#p=${place}&k=${fingerprint}`;
}
export function parsePlaceFragment(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  if (!raw || raw.length > 16384) return null;
  const params = new URLSearchParams(raw);
  if (params.getAll('p').length !== 1 || params.getAll('k').length !== 1) return null;
  const place = params.get('p') || '';
  const fingerprint = params.get('k') || '';
  if (!validHex(place, 32) || !validHex(fingerprint, 32)) return null;
  if (place !== fingerprint) return null;
  return { place, fingerprint };
}

export function isAllowedRelayUrl(raw, { allowLoopback = false } = {}) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  const loopback = allowLoopback && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  if (u.protocol !== 'https:' && !(loopback && u.protocol === 'http:')) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== '/' && u.pathname !== '') return null;
  return u.origin;
}

export function relayWsUrl(relayUrl, place, role, { allowLoopback = false } = {}) {
  const origin = isAllowedRelayUrl(relayUrl, { allowLoopback });
  if (!origin) throw new Error('Invalid relay address');
  unhex(place, 32);
  if (role !== 'computer' && role !== 'phone') throw new Error('Invalid role');
  const u = new URL(origin);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = `/r/${place}`;
  u.search = `?role=${role}`;
  return u.toString();
}

// Every connection must use new ECDH keys and nonces. All public fields are
// bound into the key and comparison code; callers must check the pinned
// computer fingerprint and arrange an owner-confirmed comparison of the code.
export async function createSession({ role, privateKey, computerIdentity, computerKey, phoneKey, computerNonce, phoneNonce }) {
  if (role !== 'computer' && role !== 'phone') throw new Error('Invalid role');
  unhex(computerIdentity, 32);
  unhex(computerKey, 65);
  unhex(phoneKey, 65);
  unhex(computerNonce, 32);
  unhex(phoneNonce, 32);
  if (computerKey === phoneKey || computerNonce === phoneNonce) throw new Error('Invalid exchange');
  const transcript = bytes(JSON.stringify(['crew-relay', VERSION, computerIdentity, computerKey, phoneKey, computerNonce, phoneNonce]));
  const peer = await subtle.importKey('raw', unhex(role === 'computer' ? phoneKey : computerKey, 65), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
  const material = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
  const salt = await digest(transcript);
  const derive = (label, n) => subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: bytes(`crew-relay-v1:${label}`) }, material, n);
  const [c2p, p2c, proof] = await Promise.all([derive('computer-to-phone', 256), derive('phone-to-computer', 256), derive('comparison', 256)]);
  const sendKey = await subtle.importKey('raw', role === 'computer' ? c2p : p2c, 'AES-GCM', false, ['encrypt']);
  const receiveKey = await subtle.importKey('raw', role === 'computer' ? p2c : c2p, 'AES-GCM', false, ['decrypt']);
  const proofKey = await subtle.importKey('raw', proof, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const codeBytes = new Uint8Array(await subtle.sign('HMAC', proofKey, bytes('digits')));
  // Six digit codes necessarily have collisions. Pairing therefore also
  // requires the full 256-bit commitment to match; digits alone never grant it.
  const code = String(new DataView(codeBytes.buffer).getUint32(0) % 1000000).padStart(6, '0');
  const commitment = hex(await subtle.sign('HMAC', proofKey, bytes('commitment')));
  let sendCounter = 0, receiveCounter = 0, sendBusy = false, receiveBusy = false;
  const nonce = (counter) => { const iv = new Uint8Array(12); new DataView(iv.buffer).setBigUint64(4, BigInt(counter)); return iv; };
  const aad = (direction, counter) => bytes(JSON.stringify(['crew-relay-frame', VERSION, direction, counter, hex(salt)]));
  return Object.freeze({
    code,
    commitment,
    matches(peerSession) {
      return Boolean(peerSession && peerSession.code === code && peerSession.commitment === commitment);
    },
    async seal(value) {
      if (sendBusy || sendCounter >= Number.MAX_SAFE_INTEGER) throw new Error('Session unavailable');
      sendBusy = true;
      try {
        const plaintext = bytes(JSON.stringify(value));
        if (plaintext.byteLength > Math.floor((MAX_FRAME_BYTES - 256) / 2) - 16) throw new Error('Message too large');
        const counter = sendCounter + 1;
        const direction = role === 'computer' ? 'c2p' : 'p2c';
        const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv: nonce(counter), additionalData: aad(direction, counter) }, sendKey, plaintext);
        sendCounter = counter;
        return { v: VERSION, counter, ciphertext: hex(ciphertext) };
      } finally {
        sendBusy = false;
      }
    },
    async open(frame) {
      if (receiveBusy) throw new Error('Session unavailable');
      receiveBusy = true;
      try {
        if (!frame || frame.v !== VERSION || !Number.isSafeInteger(frame.counter) || frame.counter !== receiveCounter + 1 || typeof frame.ciphertext !== 'string' || frame.ciphertext.length > MAX_FRAME_BYTES - 256 || frame.ciphertext.length < 32 || frame.ciphertext.length % 2 || !/^[0-9a-f]+$/.test(frame.ciphertext)) {
          throw new Error('Invalid frame');
        }
        const ciphertext = unhex(frame.ciphertext, frame.ciphertext.length / 2);
        const direction = role === 'computer' ? 'p2c' : 'c2p';
        const plaintext = await subtle.decrypt({ name: 'AES-GCM', iv: nonce(frame.counter), additionalData: aad(direction, frame.counter) }, receiveKey, ciphertext);
        const value = JSON.parse(decoder.decode(plaintext));
        receiveCounter = frame.counter;
        return value;
      } finally {
        receiveBusy = false;
      }
    },
  });
}

// Computer binds its ephemeral ECDH exchange to its Ed25519 identity key.
const handshakeText = ({ identity, computerKey, computerNonce, phoneKey, phoneNonce }) =>
  bytes(JSON.stringify(['crew-relay-dh', VERSION, identity, computerKey, computerNonce, phoneKey, phoneNonce]));
export async function signHandshake(privateKey, fields) {
  unhex(fields.identity, 32);
  unhex(fields.computerKey, 65);
  unhex(fields.computerNonce, 32);
  unhex(fields.phoneKey, 65);
  unhex(fields.phoneNonce, 32);
  return hex(await subtle.sign('Ed25519', privateKey, handshakeText(fields)));
}
export async function verifyHandshake(fields, signature) {
  if (!validHex(signature, 64)) return false;
  try {
    unhex(fields.identity, 32);
    unhex(fields.computerKey, 65);
    unhex(fields.computerNonce, 32);
    unhex(fields.phoneKey, 65);
    unhex(fields.phoneNonce, 32);
    const key = await subtle.importKey('raw', unhex(fields.identity, 32), 'Ed25519', false, ['verify']);
    return await subtle.verify('Ed25519', key, unhex(signature, 64), handshakeText(fields));
  } catch {
    return false;
  }
}

// A relay creates a separate verifier for each incoming computer connection.
// Challenges are single-use, short-lived, and bound to the presented identity.
const challengeText = (identity, challenge) => bytes(JSON.stringify(['crew-relay-challenge', VERSION, identity, challenge]));
export async function signChallenge(privateKey, identity, challenge) {
  unhex(identity, 32);
  unhex(challenge, 32);
  return hex(await subtle.sign('Ed25519', privateKey, challengeText(identity, challenge)));
}
export function newChallenge(identity, { now = Date.now, lifetimeMs = 30_000 } = {}) {
  unhex(identity, 32);
  if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0 || lifetimeMs > 30_000) throw new Error('Invalid challenge lifetime');
  const challenge = randomNonce();
  const deadline = now() + lifetimeMs;
  let used = false;
  return Object.freeze({
    challenge,
    async verify(signature) {
      if (used || now() >= deadline) return false;
      used = true;
      if (!validHex(signature, 64)) return false;
      try {
        const key = await subtle.importKey('raw', unhex(identity, 32), 'Ed25519', false, ['verify']);
        return await subtle.verify('Ed25519', key, unhex(signature, 64), challengeText(identity, challenge));
      } catch {
        return false;
      }
    },
  });
}

// Strict validator for relay wire envelopes (no content inspected or logged).
export function isEncryptedFrame(msg) {
  return Boolean(
    msg &&
    typeof msg === 'object' &&
    msg.v === VERSION &&
    Number.isSafeInteger(msg.counter) &&
    msg.counter >= 1 &&
    typeof msg.ciphertext === 'string' &&
    msg.ciphertext.length >= 32 &&
    msg.ciphertext.length <= MAX_FRAME_BYTES - 256 &&
    msg.ciphertext.length % 2 === 0 &&
    /^[0-9a-f]+$/.test(msg.ciphertext),
  );
}
export function isHelloMessage(msg) {
  return Boolean(
    msg &&
    typeof msg === 'object' &&
    msg.v === VERSION &&
    msg.type === 'hello' &&
    validHex(msg.phoneKey, 65) &&
    validHex(msg.phoneNonce, 32),
  );
}
export function isWelcomeMessage(msg) {
  return Boolean(
    msg &&
    typeof msg === 'object' &&
    msg.v === VERSION &&
    msg.type === 'welcome' &&
    validHex(msg.computerIdentity, 32) &&
    validHex(msg.computerKey, 65) &&
    validHex(msg.computerNonce, 32) &&
    validHex(msg.signature, 64),
  );
}
export function isAuthMessage(msg) {
  return Boolean(
    msg &&
    typeof msg === 'object' &&
    msg.v === VERSION &&
    msg.type === 'auth' &&
    validHex(msg.identity, 32) &&
    validHex(msg.signature, 64),
  );
}
