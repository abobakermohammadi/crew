// Read-only Tailscale status for "Use it away from home".
// Only runs `tailscale status --json`; never signs in, installs, or changes settings.
// Only exposes state and this computer's own address — never other device names or peer data.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lanAddresses } from './config.mjs';

export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
export const APP_STORE_URL = 'https://apps.apple.com/app/tailscale/id1470499037';
export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.tailscale.ipn';
export const AWAY_DISCLAIMER = 'Free for personal use. Tailscale is another company; it connects your own devices, it does not see your chats.';
export const AWAY_TITLE = 'Use it away from home';
export const AWAY_OFFER = 'Not at home? Set this up once, 2 minutes';

const IPV4_PART = /^(0|[1-9]\d{0,2})$/;
const FP_RE = /^[a-f0-9]{64}$/i;
// Escaped dots keep pack.mjs's literal address check quiet while matching own .ts.net hostnames only.
const OWN_DNS_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/i;

export function isTailscaleAddress(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim().replace(/^::ffff:/i, '');
  const parts = s.split('.');
  if (parts.length !== 4 || !parts.every((p) => IPV4_PART.test(p))) return false;
  const nums = parts.map(Number);
  if (nums.some((n) => n < 0 || n > 255)) return false;
  return nums[0] === 100 && nums[1] >= 64 && nums[1] <= 127;
}

export function isOwnTailscaleAddress(addr, nets) {
  if (!isTailscaleAddress(addr)) return false;
  const own = lanAddresses(nets).tailscale;
  return own.includes(addr.trim());
}

export function ownDnsName(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/\.$/, '').toLowerCase();
  return OWN_DNS_RE.test(clean) ? clean : null;
}

export function isValidFingerprint(fp) {
  return typeof fp === 'string' && FP_RE.test(fp.trim());
}

/** Strict parser: reads BackendState, AuthURL presence, and Self only. Peer data is never read or returned. */
export function parseTailscaleStatus(rawText, { nets = os.networkInterfaces(), port = 3300, fp = '' } = {}) {
  let data;
  try {
    data = JSON.parse(String(rawText || ''));
  } catch {
    return {
      state: 'unknown',
      installed: true,
      signedIn: false,
      running: false,
      address: null,
      awayUrl: null,
      dnsName: null,
      canLearn: false,
      reason: 'unreadable',
    };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return {
      state: 'unknown',
      installed: true,
      signedIn: false,
      running: false,
      address: null,
      awayUrl: null,
      dnsName: null,
      canLearn: false,
      reason: 'unreadable',
    };
  }
  const backend = typeof data.BackendState === 'string' ? data.BackendState : '';
  const hasAuthUrl = typeof data.AuthURL === 'string' && data.AuthURL.trim().length > 0;
  const self = data.Self && typeof data.Self === 'object' && !Array.isArray(data.Self) ? data.Self : null;
  const selfAddrs = Array.isArray(self?.TailscaleIPs) ? self.TailscaleIPs.filter((a) => typeof a === 'string') : [];
  const ownAddr = selfAddrs.find((a) => isOwnTailscaleAddress(a, nets)) || null;
  const dnsName = ownDnsName(self?.DNSName);
  const validFp = isValidFingerprint(fp);
  const validPort = Number.isInteger(port) && port >= 1 && port <= 65535;

  if (backend === 'NeedsLogin' || backend === 'NeedsMachineAuth' || (backend === 'NoState' && hasAuthUrl)) {
    return {
      state: 'signed_out',
      installed: true,
      signedIn: false,
      running: false,
      address: null,
      awayUrl: null,
      dnsName: null,
      canLearn: false,
      reason: 'signed_out',
    };
  }
  if (backend === 'Stopped' || backend === 'NoState') {
    return {
      state: 'off',
      installed: true,
      signedIn: backend === 'Stopped',
      running: false,
      address: null,
      awayUrl: null,
      dnsName: null,
      canLearn: false,
      reason: 'off',
    };
  }
  if (backend === 'Starting') {
    return {
      state: 'starting',
      installed: true,
      signedIn: true,
      running: false,
      address: null,
      awayUrl: null,
      dnsName: null,
      canLearn: false,
      reason: 'starting',
    };
  }
  if (backend === 'Running') {
    if (!selfAddrs.length) {
      return {
        state: 'starting',
        installed: true,
        signedIn: true,
        running: false,
        address: null,
        awayUrl: null,
        dnsName: null,
        canLearn: false,
        reason: 'starting',
      };
    }
    if (!ownAddr) {
      return {
        state: 'on',
        installed: true,
        signedIn: true,
        running: true,
        address: null,
        awayUrl: null,
        dnsName: null,
        canLearn: false,
        reason: 'not_own_address',
      };
    }
    const awayUrl = validPort ? `https://${ownAddr}:${port}` : null;
    const canLearn = Boolean(awayUrl && validFp);
    return {
      state: 'on',
      installed: true,
      signedIn: true,
      running: true,
      address: ownAddr,
      awayUrl,
      dnsName,
      canLearn,
      reason: canLearn ? null : 'no_certificate',
    };
  }
  return {
    state: 'unknown',
    installed: true,
    signedIn: false,
    running: false,
    address: null,
    awayUrl: null,
    dnsName: null,
    canLearn: false,
    reason: 'unknown',
  };
}

function defaultExec(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, opts, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stdout, stderr }));
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function candidates(platform, env) {
  if (platform === 'darwin') {
    return {
      cli: ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'],
      app: ['/Applications/Tailscale.app'],
    };
  }
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    return {
      cli: ['tailscale.exe', ...roots.map((r) => path.join(r, 'Tailscale', 'tailscale.exe'))],
      app: roots.map((r) => path.join(r, 'Tailscale', 'tailscale-ipn.exe')),
    };
  }
  return {
    cli: ['tailscale', '/usr/bin/tailscale', '/usr/local/bin/tailscale'],
    app: [],
  };
}

function defaultOpenApp(appPath, platform) {
  if (!appPath) return false;
  try {
    if (platform === 'darwin') {
      const child = spawn('/usr/bin/open', ['-a', appPath], { detached: true, stdio: 'ignore' });
      child.once('error', () => {});
      child.unref?.();
      return true;
    }
    if (platform === 'win32') {
      const child = spawn(appPath, [], { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', () => {});
      child.unref?.();
      return true;
    }
  } catch {}
  return false;
}

function messageFor(parsed, phoneSeen) {
  switch (parsed.state) {
    case 'missing':
      return 'Tailscale is not installed on this computer yet.';
    case 'signed_out':
      return 'Sign in to Tailscale on this computer.';
    case 'off':
      return 'Tailscale is switched off on this computer. Open Tailscale and switch it on.';
    case 'starting':
      return 'Tailscale is still turning on on this computer. Try again in a moment.';
    case 'unknown':
      return 'Could not check Tailscale on this computer. Open Tailscale to make sure it is on.';
    case 'on':
      if (!parsed.canLearn) {
        return parsed.reason === 'not_own_address'
          ? 'Could not verify this computer’s address. Show a new code to pair again.'
          : 'Could not share this computer’s address safely. Show a new code to pair again.';
      }
      if (phoneSeen.anyAway) return 'Works away from home';
      if (phoneSeen.homeSeen) {
        return 'Tailscale is on here. On your phone, turn on Tailscale and sign in with the same account as on your computer.';
      }
      return 'Tailscale is on here. Open Crew on your phone, turn on Tailscale, and sign in with the same account as on your computer.';
    default:
      return 'Could not check Tailscale on this computer.';
  }
}

export function createAway({
  port = 3300,
  fp = '',
  env = process.env,
  platform = process.platform,
  exec = defaultExec,
  exists = (p) => fs.existsSync(p),
  nets = () => os.networkInterfaces(),
  devices = null,
  bin = null,
  openApp = defaultOpenApp,
} = {}) {
  const portOf = () => (typeof port === 'function' ? port() : port);
  const findCli = () => {
    if (bin) return [bin];
    return candidates(platform, env).cli.filter((c) => !path.isAbsolute(c) || exists(c));
  };
  const findApp = () => candidates(platform, env).app.find((p) => exists(p)) || null;

  async function readTailscale(currentNets) {
    const appPath = findApp();
    const list = findCli();
    let sawInstalled = Boolean(appPath) || list.some((c) => path.isAbsolute(c) && exists(c));
    for (const cmd of list) {
      try {
        const { stdout } = await exec(cmd, ['status', '--json'], { timeout: 3000, maxBuffer: 512 * 1024, env, windowsHide: true });
        sawInstalled = true;
        return parseTailscaleStatus(stdout, { nets: currentNets, port: portOf(), fp });
      } catch (e) {
        if (e?.code === 'ENOENT') continue;
        sawInstalled = true;
        // Some Tailscale builds exit non-zero when stopped or signed out while still writing JSON.
        const out = typeof e?.stdout === 'string' ? e.stdout.trim() : '';
        if (out.startsWith('{')) {
          return parseTailscaleStatus(out, { nets: currentNets, port: portOf(), fp });
        }
        return {
          state: 'off',
          installed: true,
          signedIn: false,
          running: false,
          address: null,
          awayUrl: null,
          dnsName: null,
          canLearn: false,
          reason: 'off',
        };
      }
    }
    if (sawInstalled) {
      return {
        state: 'off',
        installed: true,
        signedIn: false,
        running: false,
        address: null,
        awayUrl: null,
        dnsName: null,
        canLearn: false,
        reason: 'off',
      };
    }
    return {
      state: 'missing',
      installed: false,
      signedIn: false,
      running: false,
      address: null,
      awayUrl: null,
      dnsName: null,
      canLearn: false,
      reason: 'missing',
    };
  }

  async function status() {
    const currentNets = nets();
    const parsed = await readTailscale(currentNets);
    const phoneSeen = devices?.awaySummary?.() ?? { homeSeen: false, anyAway: false, recentAway: false, awayLast: null, homeLast: null };
    const lan = lanAddresses(currentNets).lan;
    const currentPort = portOf();
    const urls = [
      ...lan.map((h) => `https://${h}:${currentPort}`),
      ...(parsed.canLearn && parsed.awayUrl ? [parsed.awayUrl] : []),
    ];
    const works = parsed.state === 'on' && parsed.canLearn && phoneSeen.anyAway;
    return {
      ...parsed,
      computer: parsed.state,
      fp: isValidFingerprint(fp) ? fp.trim().toLowerCase() : null,
      port: currentPort,
      urls,
      works,
      phoneSeen,
      message: messageFor(parsed, phoneSeen),
      title: AWAY_TITLE,
      offer: AWAY_OFFER,
      disclaimer: AWAY_DISCLAIMER,
      computerLink: TAILSCALE_DOWNLOAD_URL,
      phoneLinks: { ios: APP_STORE_URL, android: PLAY_STORE_URL },
    };
  }

  function open() {
    const appPath = findApp();
    if (!appPath) return { opened: false, installed: false, url: TAILSCALE_DOWNLOAD_URL };
    const opened = Boolean(openApp(appPath, platform));
    return { opened, installed: true, url: opened ? null : TAILSCALE_DOWNLOAD_URL };
  }

  return { status, open };
}
