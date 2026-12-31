// Print the public half of this computer's existing relay identity, and nothing else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function ownerPublicKey(file) {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const privateKey = crypto.createPrivateKey({ key: saved.identityPrivateJwk, format: 'jwk' });
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Invalid identity');
  const publicJwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
  const publicKey = Buffer.from(publicJwk.x, 'base64url');
  if (publicKey.length !== 32 || publicKey.toString('hex') !== saved.identityPublicHex) throw new Error('Invalid identity');
  return publicKey.toString('hex');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const dir = process.env.CREW_CONFIG_DIR || path.join(process.env.HOME || os.homedir(), '.config', 'crew');
    process.stdout.write(ownerPublicKey(path.join(dir, 'telegram-relay.json')) + '\n');
  } catch {
    process.stderr.write('No valid relay identity found. Start Telegram on this computer first.\n');
    process.exitCode = 1;
  }
}
