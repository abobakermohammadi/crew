import { dpapi } from './protect.mjs';
// The pairing lives in one file in the user's own profile: %LOCALAPPDATA%\Crew\config.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function crewDir(env = process.env, platform = process.platform) {
  if (env.CREW_HELPER_DIR) return env.CREW_HELPER_DIR;
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(os.homedir(), 'AppData', 'Local'), 'Crew');
  return path.join(os.homedir(), '.config', 'crew-helper');
}

/** 1-40 letters, digits, space . _ - ' and never the Mac's own name. */
export function machineName(wanted, macName = '') {
  let name = String(wanted || '').normalize('NFKD').replace(/[^A-Za-z0-9 ._'-]/g, '').trim().slice(0, 40).trim() || 'Windows PC';
  if (name.toLowerCase() === String(macName).toLowerCase()) name = `${name.slice(0, 37)} PC`;
  return name;
}

export function parsePairing(link, { computer = os.hostname() } = {}) {
  const m = /^crew-machine:\/\/pair\?d=([A-Za-z0-9_-]+={0,2})$/.exec(String(link).trim());
  if (!m) throw new Error('That is not a machine pairing link. On the Mac run: node gateway/pair.mjs --machine');
  let d;
  try {
    d = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('The pairing link is damaged. Copy the whole line again.');
  }
  // The owner's apps that asked to see a PC. Offered to setup, never saved as trust by itself.
  const invited = Array.isArray(d?.viewers) ? d.viewers.filter((v) => typeof v?.pub === 'string').slice(0, 8) : [];
  return { ...validate({ urls: d?.urls, token: d?.token, fp: d?.fp, name: machineName(computer, d?.name) }), ...(invited.length ? { invited } : {}) };
}

export function validate(c) {
  const urls = Array.isArray(c?.urls) ? c.urls.filter((u) => typeof u === 'string' && /^https:\/\/[^\s/?#@]+\/?$/.test(u)) : [];
  if (!urls.length) throw new Error('The pairing has no gateway address.');
  if (typeof c.token !== 'string' || !/^[\x21-\x7e]{32,200}$/.test(c.token)) throw new Error('The pairing has no usable token.');
  if (!/^[0-9a-f]{64}$/i.test(c.fp || '')) throw new Error('The pairing has no certificate fingerprint.');
  return { urls, token: c.token, fp: c.fp.toLowerCase(), name: machineName(c.name),
    // Nobody is in the list until a person at this PC said yes to that one device.
    ...(c.screen?.key && Array.isArray(c.screen.viewers)
      ? { screen: { key: c.screen.key, viewers: c.screen.viewers.filter((v) => typeof v?.pub === 'string')
        .map((v) => ({ pub: v.pub, control: v.control === true, ...(typeof v.name === 'string' ? { name: v.name.slice(0, 40) } : {}) })) } } : {}) };
}

// Avoid launching PowerShell on every screen policy check.
let cached;
export function loadConfig(dir) {
  const raw = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
  if (cached?.raw === raw) return structuredClone(cached.config);
  const data = JSON.parse(raw);
  const config = validate(data.protected ? JSON.parse(dpapi(Buffer.from(data.protected, 'base64'), true)) : data);
  cached = { raw, config: structuredClone(config) };
  return config;
}

export function saveConfig(dir, config) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'config.json');
  const data = process.platform === 'win32' ? { protected: dpapi(JSON.stringify(config)).toString('base64') } : config;
  fs.writeFileSync(file + '.tmp', JSON.stringify(data) + '\n', { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  return file;
}
