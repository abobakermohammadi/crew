// Where Crew keeps its token and certificate, and every environment override.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selfSigned } from './selfcert.mjs';

export const here = path.dirname(fileURLToPath(import.meta.url));

export function lanAddresses(nets = os.networkInterfaces()) {
  const lan = [];
  const tailscale = [];
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      const [a, b] = n.address.split('.').map(Number);
      if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) lan.push(n.address);
      else if (a === 100 && b >= 64 && b <= 127) tailscale.push(n.address);
    }
  }
  return { lan, tailscale };
}

/** The name this Mac answers to on its own network (Bonjour), as a list. */
export function localNames(ask = () => execFileSync('scutil', ['--get', 'LocalHostName'], { timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).toString()) {
  if (process.platform !== 'darwin') return [];
  try {
    const name = ask().trim();
    return /^[A-Za-z0-9-]{1,63}$/.test(name) ? [`${name}.local`] : [];
  } catch {
    return [];
  }
}

export function computerName() {
  if (process.platform === 'darwin') {
    try {
      const n = execFileSync('scutil', ['--get', 'ComputerName'], { timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      if (n) return n;
    } catch {}
  }
  return os.hostname().replace(/\.(local|home)$/, '');
}

const privateFile = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });

function ensureToken(dir, name = 'token') {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) privateFile(file, crypto.randomBytes(32).toString('base64url') + '\n');
  fs.chmodSync(file, 0o600);
  const token = fs.readFileSync(file, 'utf8').trim();
  if (token.length < 32) throw new Error(`The token in ${file} is too short. Remove it to make a new one.`);
  return token;
}

// Made once and then left alone: clients pin its fingerprint.
function ensureCert(dir, platform = process.platform) {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  // A PC has no openssl: both are made at once by hand. An existing pair is never replaced.
  if (platform === 'win32' && !(fs.existsSync(key) && fs.existsSync(cert))) {
    const { lan, tailscale } = lanAddresses();
    const made = selfSigned({ ips: ['127.0.0.1', ...lan, ...tailscale] });
    fs.writeFileSync(key, made.key, { mode: 0o600 });
    fs.writeFileSync(cert, made.cert, { mode: 0o600 });
  }
  if (!fs.existsSync(key)) {
    execFileSync('openssl', ['genrsa', '-out', key, '2048'], { stdio: 'ignore' });
  }
  fs.chmodSync(key, 0o600);
  if (!fs.existsSync(cert)) {
    const { lan, tailscale } = lanAddresses();
    const san = ['DNS:localhost', ...['127.0.0.1', ...lan, ...tailscale].map((ip) => `IP:${ip}`)].join(',');
    execFileSync('openssl', ['req', '-new', '-x509', '-sha256', '-key', key, '-out', cert, '-days', '3650', '-subj', '/CN=Crew',
      '-addext', `subjectAltName=${san}`, '-addext', 'extendedKeyUsage=serverAuth'], { stdio: 'ignore' });
  }
  fs.chmodSync(cert, 0o600);
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

export const fingerprint = (certPem) => crypto.createHash('sha256').update(new crypto.X509Certificate(certPem).raw).digest('hex');

function findBrain(env) {
  if (env.CREW_BRAIN) return env.CREW_BRAIN;
  const build = path.join(here, '..', 'brain', '.build');
  const names = ['crew-brain', 'CrewBrain', 'brain'];
  const all = ['release', 'debug'].flatMap((c) => names.map((n) => path.join(build, c, n)));
  return all.find((f) => fs.existsSync(f)) || all[0];
}

export function loadConfig(env = process.env) {
  const home = env.HOME || os.homedir();
  const dir = env.CREW_CONFIG_DIR || path.join(home, '.config', 'crew');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const token = ensureToken(dir);
  const tls = ensureCert(dir, env.CREW_PLATFORM || process.platform);
  return {
    env,
    home,
    dir,
    token,
    // Each may do only its own things: agents ask for hands and share; machines report.
    agentToken: ensureToken(dir, 'agent-token'),
    machineToken: ensureToken(dir, 'machine-token'),
    tls,
    fp: fingerprint(tls.cert),
    port: env.CREW_PORT === undefined ? 3300 : Number(env.CREW_PORT),
    // Only tests set these: a stand-in deck over https. Normally the gateway reads the agents itself (own.mjs).
    deckUrl: env.CREW_DECK_URL,
    deckDir: env.CREW_DECK_DIR,
    brainPath: findBrain(env),
  };
}
