// Updates from published GitHub Releases of abobakermohammadi/crew only.
// Public API, no sign-in, nothing about the person is sent.
// Every manifest is verified with Ed25519 (node:crypto); every file is checked by size and sha256.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { Failure } from './errors.mjs';

export const UPDATE_REPO = 'abobakermohammadi/crew';
export const UPDATE_API_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
export const ALLOWED_GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
]);
export const MANIFEST_NAME = 'crew-manifest.json';
export const SIGNATURE_NAME = 'crew-manifest.sig';
export const WINDOWS_ZIP_NAME = 'Crew-Windows-full.zip';
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_SIG_BYTES = 4096;
export const MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024;
export const MAX_REDIRECTS = 5;
export const CURRENT_VERSION = '0.1.5';

// Owner pastes the Ed25519 SPKI public key (base64) printed by `node tools/release.mjs --init-key`.
// The private key lives only in the owner's macOS Keychain, never in this repository.
export const UPDATE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAspHGBaFoeuh485YFGaKSfQSXhaDafAPjoNGLhuenHHQ=';

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const SAFE_NAME_RE = /^[A-Za-z0-9._-]+$/;

export function parseVersion(value) {
  const clean = String(value ?? '').trim().replace(/^v/, '');
  const m = SEMVER_RE.exec(clean);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

function cleanLine(text, max = 120) {
  return String(text ?? '').replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
}

export function formatUpdateLine(changes) {
  const list = (Array.isArray(changes) ? changes : []).map((c) => cleanLine(c, 80)).filter(Boolean).slice(0, 3);
  const summary = list.length ? list.join(', ') : 'A newer version of Crew is ready';
  return `New version: ${summary}. Update / Later`;
}

export function macUpdatePrompt({ version, tag, repo = UPDATE_REPO }) {
  const safeTag = /^v?\d+\.\d+\.\d+$/.test(String(tag || '')) ? String(tag) : `v${version}`;
  return [
    `Update my Crew app to release ${safeTag} from https://github.com/${repo}/releases/tag/${safeTag}.`,
    `Get only that published release's source (do not pull a plain branch).`,
    `Verify the release files match crew-manifest.json and crew-manifest.sig, build with desktop/build.sh, and swap in place with desktop/swap.sh.`,
    `Do not touch my chats, accounts, or settings.`,
  ].join(' ');
}

export function loadPublicKey(key) {
  if (!key) throw new Failure(409, 'Updates are not set up with a signing key yet. Nothing was installed.');
  if (typeof key === 'object' && key.type === 'public') return key;
  const raw = String(key).trim();
  try {
    if (raw.startsWith('-----BEGIN PUBLIC KEY-----')) {
      const k = crypto.createPublicKey(raw);
      if (k.asymmetricKeyType !== 'ed25519') throw new Error('not ed25519');
      return k;
    }
    const der = Buffer.from(raw, 'base64');
    const k = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (k.asymmetricKeyType !== 'ed25519') throw new Error('not ed25519');
    return k;
  } catch {
    throw new Failure(409, 'The update signing key could not be read. Nothing was installed.');
  }
}

export function assertAllowedUrl(rawUrl, { allowedHosts = ALLOWED_GITHUB_HOSTS, allowHttp = false, requirePathPrefix = '' } = {}) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    throw new Failure(409, 'Update stopped: the release address is not valid. Nothing was installed.');
  }
  const protoOk = u.protocol === 'https:' || (allowHttp && u.protocol === 'http:');
  if (!protoOk) {
    throw new Failure(409, `Update stopped: unsafe address (${u.protocol}). Only HTTPS on GitHub is allowed. Nothing was installed.`);
  }
  if (u.username || u.password) {
    throw new Failure(409, 'Update stopped: the release address contains login details. Nothing was installed.');
  }
  const host = u.hostname.toLowerCase();
  if (!allowedHosts.has(host)) {
    throw new Failure(409, `Update stopped: unexpected address (${host}). Updates come only from GitHub. Nothing was installed.`);
  }
  if (requirePathPrefix && !u.pathname.startsWith(requirePathPrefix)) {
    throw new Failure(409, `Update stopped: the file is not from ${UPDATE_REPO} releases. Nothing was installed.`);
  }
  return u;
}

function requestOnce(u, { accept = 'application/octet-stream', timeoutMs = 30_000, maxBytes, destPath }) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: 'GET',
        // Public API only: no sign-in, no cookies, nothing about the person or machine.
        headers: {
          Accept: accept,
          'User-Agent': 'Crew',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ redirect: res.headers.location || '', status });
        }
        if (status < 200 || status >= 300) {
          res.resume();
          return reject(new Failure(409, `Could not reach the release on GitHub (error ${status}). Nothing was installed.`));
        }
        if (destPath) {
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          const out = fs.createWriteStream(destPath, { mode: 0o600 });
          let size = 0;
          let failed = false;
          const fail = (err) => {
            if (failed) return;
            failed = true;
            res.destroy();
            out.destroy();
            try { fs.rmSync(destPath, { force: true }); } catch {}
            reject(err);
          };
          res.on('data', (chunk) => {
            size += chunk.length;
            if (maxBytes && size > maxBytes) {
              return fail(new Failure(409, 'Update stopped: the downloaded file is larger than the signed manifest allows. Nothing was installed.'));
            }
          });
          res.on('error', () => fail(new Failure(409, 'The download broke off. Nothing was installed.')));
          out.on('error', () => fail(new Failure(409, 'Could not save the update file. Nothing was installed.')));
          out.on('finish', () => {
            if (!failed) resolve({ status, size, path: destPath });
          });
          res.pipe(out);
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (maxBytes && size > maxBytes) {
            res.destroy();
            return reject(new Failure(409, 'Update stopped: the release answer was too large. Nothing was installed.'));
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ status, data: Buffer.concat(chunks) }));
        res.on('error', () => reject(new Failure(409, 'The download broke off. Nothing was installed.')));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Failure(409, 'GitHub took too long to answer. Nothing was installed.'));
    });
    req.on('error', () => reject(new Failure(409, 'Could not reach GitHub right now. Nothing was installed.')));
    req.end();
  });
}

export async function fetchWithSafeRedirects(rawUrl, opts = {}) {
  const {
    allowedHosts = ALLOWED_GITHUB_HOSTS,
    allowHttp = false,
    maxRedirects = MAX_REDIRECTS,
    requirePathPrefix = '',
    accept = 'application/octet-stream',
    timeoutMs = 30_000,
    maxBytes = MAX_DOWNLOAD_BYTES,
    destPath = null,
  } = opts;
  let current = assertAllowedUrl(rawUrl, { allowedHosts, allowHttp, requirePathPrefix });
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await requestOnce(current, { accept, timeoutMs, maxBytes, destPath });
    if (res.redirect === undefined) return res;
    if (!res.redirect) {
      throw new Failure(409, 'Update stopped: GitHub returned an empty redirect. Nothing was installed.');
    }
    if (hop === maxRedirects) {
      throw new Failure(409, 'Update stopped: too many redirects. Nothing was installed.');
    }
    let next;
    try {
      next = new URL(res.redirect, current).href;
    } catch {
      throw new Failure(409, 'Update stopped: the redirect address is not valid. Nothing was installed.');
    }
    current = assertAllowedUrl(next, { allowedHosts, allowHttp });
  }
  throw new Failure(409, 'Update stopped: too many redirects. Nothing was installed.');
}

export function verifyManifest(rawBytes, sigText, { publicKey = UPDATE_PUBLIC_KEY, currentVersion = CURRENT_VERSION, expectedRepo = UPDATE_REPO } = {}) {
  const keyObj = loadPublicKey(publicKey);
  const bytes = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
  const sigClean = String(sigText ?? '').trim();
  if (!sigClean || !/^[A-Za-z0-9+/=]+$/.test(sigClean)) {
    throw new Failure(409, 'Update stopped: the release signature is missing or damaged. Nothing was installed.');
  }
  const sigBuf = Buffer.from(sigClean, 'base64');
  let valid = false;
  try {
    valid = sigBuf.length === 64 && crypto.verify(null, bytes, keyObj, sigBuf);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new Failure(409, 'Update stopped: the release signature does not match Crew’s key. Nothing was installed.');
  }
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Failure(409, 'Update stopped: the release manifest could not be read. Nothing was installed.');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Failure(409, 'Update stopped: the release manifest is not valid. Nothing was installed.');
  }
  if (manifest.repo !== expectedRepo) {
    throw new Failure(409, `Update stopped: that release is not for ${expectedRepo}. Nothing was installed.`);
  }
  const version = String(manifest.version ?? '').trim().replace(/^v/, '');
  if (!parseVersion(version)) {
    throw new Failure(409, 'Update stopped: the release version number is not valid. Nothing was installed.');
  }
  const cmp = compareVersions(version, currentVersion);
  if (cmp === null || cmp <= 0) {
    throw new Failure(409, `Update stopped: version ${version} is not newer than your version (${currentVersion}). Nothing was installed.`);
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Failure(409, 'Update stopped: the release manifest lists no files. Nothing was installed.');
  }
  const files = [];
  for (const f of manifest.files) {
    if (!f || typeof f !== 'object') {
      throw new Failure(409, 'Update stopped: a file entry in the manifest is not valid. Nothing was installed.');
    }
    const name = String(f.name ?? '');
    if (!SAFE_NAME_RE.test(name) || name.includes('..')) {
      throw new Failure(409, 'Update stopped: a file name in the manifest is not safe. Nothing was installed.');
    }
    const size = Number(f.size);
    if (!Number.isInteger(size) || size < 0 || size > MAX_DOWNLOAD_BYTES) {
      throw new Failure(409, 'Update stopped: a file size in the manifest is not valid. Nothing was installed.');
    }
    const sha256 = String(f.sha256 ?? '').toLowerCase();
    if (!SHA256_RE.test(sha256)) {
      throw new Failure(409, 'Update stopped: a checksum in the manifest is not valid. Nothing was installed.');
    }
    files.push({ name, size, sha256 });
  }
  const changes = (Array.isArray(manifest.changes) ? manifest.changes : [])
    .map((c) => cleanLine(c, 120))
    .filter(Boolean)
    .slice(0, 3);
  const tag = /^v?\d+\.\d+\.\d+$/.test(String(manifest.tag || '')) ? String(manifest.tag) : `v${version}`;
  return { version, tag, repo: manifest.repo, changes, files };
}

export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (d) => {
      size += d.length;
      hash.update(d);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve({ size, sha256: hash.digest('hex') }));
  });
}

export async function verifyFileSum(filePath, expected) {
  let actual;
  try {
    actual = await sha256File(filePath);
  } catch {
    throw new Failure(409, 'Update stopped: could not read the downloaded file. Nothing was installed.');
  }
  if (actual.size !== expected.size) {
    throw new Failure(409, `Update stopped: the file size does not match (${actual.size} instead of ${expected.size}). Nothing was installed.`);
  }
  if (actual.sha256 !== String(expected.sha256).toLowerCase()) {
    throw new Failure(409, 'Update stopped: the file checksum does not match. Nothing was installed.');
  }
  return actual;
}

export function createUpdater({
  configDir,
  env = process.env,
  currentVersion = CURRENT_VERSION,
  platform = process.platform,
  publicKey = UPDATE_PUBLIC_KEY,
  repo = UPDATE_REPO,
  apiUrl = UPDATE_API_URL,
  latestUrl = `https://github.com/${repo}/releases/latest/download/`,
  allowedHosts = ALLOWED_GITHUB_HOSTS,
  allowHttp = false,
  downloadPrefix = `/${repo}/releases/download/`,
  isBusy = async () => ({ busy: false, running: 0 }),
  applyWindows = null,
  checkIntervalMs = CHECK_INTERVAL_MS,
  now = () => Date.now(),
  timeoutMs = 30_000,
} = {}) {
  const stateFile = configDir ? path.join(configDir, 'update-state.json') : null;
  let state = { checkedAt: 0, dismissedVersion: '', available: null, error: '', status: 'idle', message: '' };
  let timer = null;
  let checking = null;
  let applying = false;

  const readSaved = () => {
    if (!stateFile) return;
    try {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (saved && typeof saved === 'object') {
        state.checkedAt = Number(saved.checkedAt) || 0;
        state.dismissedVersion = String(saved.dismissedVersion || '');
        if (saved.available && typeof saved.available === 'object' && compareVersions(saved.available.version, currentVersion) > 0) {
          state.available = saved.available;
        }
      }
    } catch {}
  };
  const writeSaved = () => {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({
        checkedAt: state.checkedAt,
        dismissedVersion: state.dismissedVersion,
        available: state.available,
      }), { mode: 0o600 });
      fs.renameSync(tmp, stateFile);
    } catch {}
  };
  readSaved();

  function status() {
    const avail = state.available && compareVersions(state.available.version, currentVersion) > 0 ? state.available : null;
    const dismissed = !!(avail && state.dismissedVersion === avail.version);
    const show = !!(avail && !dismissed);
    return {
      currentVersion,
      platform: platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : platform,
      status: state.status,
      checkedAt: state.checkedAt,
      available: avail ? {
        version: avail.version,
        tag: avail.tag,
        changes: avail.changes,
        line: formatUpdateLine(avail.changes),
        dismissed,
        ...(platform === 'darwin' ? { prompt: macUpdatePrompt({ version: avail.version, tag: avail.tag, repo }) } : {}),
      } : null,
      showLine: show,
      line: show ? formatUpdateLine(avail.changes) : '',
      error: state.error,
      message: state.message,
      mode: platform === 'win32' ? 'install' : 'prompt',
    };
  }

  async function runCheck() {
    state.status = 'checking';
    state.error = '';
    state.message = '';
    let release, direct = false;
    // GitHub's list may be asked 60 times an hour from one connection, by all programs together. When that is used up,
    // the fixed address of the newest release says the same; what comes from it is checked by its signature all the same.
    const res = await fetchWithSafeRedirects(apiUrl, {
      allowedHosts,
      allowHttp,
      accept: 'application/vnd.github+json',
      maxBytes: 256 * 1024,
      timeoutMs,
    }).catch((e) => {
      if (!/\(error (403|429)\)/.test(e?.message || '')) throw e;
      direct = true;
      release = { assets: [MANIFEST_NAME, SIGNATURE_NAME].map((name) => ({ name, browser_download_url: `${latestUrl}${name}` })) };
    });
    if (!release) try {
      release = JSON.parse(res.data.toString('utf8'));
    } catch {
      throw new Failure(409, 'Could not read the release list from GitHub. Nothing was installed.');
    }
    if (!release || typeof release !== 'object') {
      throw new Failure(409, 'GitHub returned an empty release. Nothing was installed.');
    }
    // Never accept drafts or prereleases.
    if (release.draft === true || release.prerelease === true) {
      state.available = null;
      state.checkedAt = now();
      state.status = 'up_to_date';
      state.message = 'You have the latest published version.';
      writeSaved();
      return status();
    }
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const manifestAsset = assets.find((a) => a && a.name === MANIFEST_NAME);
    const sigAsset = assets.find((a) => a && a.name === SIGNATURE_NAME);
    if (!manifestAsset?.browser_download_url || !sigAsset?.browser_download_url) {
      throw new Failure(409, 'This release is missing its signed manifest. Nothing was installed.');
    }
    const listPrefix = direct ? new URL(latestUrl).pathname : downloadPrefix;
    const manifestUrl = assertAllowedUrl(manifestAsset.browser_download_url, {
      allowedHosts,
      allowHttp,
      requirePathPrefix: listPrefix,
    });
    const sigUrl = assertAllowedUrl(sigAsset.browser_download_url, {
      allowedHosts,
      allowHttp,
      requirePathPrefix: listPrefix,
    });
    const [manifestRes, sigRes] = await Promise.all([
      fetchWithSafeRedirects(manifestUrl.href, { allowedHosts, allowHttp, maxBytes: MAX_MANIFEST_BYTES, timeoutMs }),
      fetchWithSafeRedirects(sigUrl.href, { allowedHosts, allowHttp, maxBytes: MAX_SIG_BYTES, timeoutMs }),
    ]);
    const verified = verifyManifest(manifestRes.data, sigRes.data.toString('utf8'), {
      publicKey,
      currentVersion,
      expectedRepo: repo,
    });
    // The signed manifest names the release; the big file comes from exactly that one, never from "latest".
    if (direct) assets.push({ name: WINDOWS_ZIP_NAME, browser_download_url: `${new URL(latestUrl).origin}${downloadPrefix}${verified.tag}/${WINDOWS_ZIP_NAME}` });
    const zipAsset = assets.find((a) => a && a.name === WINDOWS_ZIP_NAME);
    const zipEntry = verified.files.find((f) => f.name === WINDOWS_ZIP_NAME);
    let zipUrl = '';
    if (zipAsset?.browser_download_url) {
      zipUrl = assertAllowedUrl(zipAsset.browser_download_url, {
        allowedHosts,
        allowHttp,
        requirePathPrefix: downloadPrefix,
      }).href;
    }
    state.available = {
      ...verified,
      manifestRaw: manifestRes.data.toString('base64'),
      sigRaw: sigRes.data.toString('utf8').trim(),
      windowsZip: zipEntry && zipUrl ? { url: zipUrl, size: zipEntry.size, sha256: zipEntry.sha256, name: zipEntry.name } : null,
    };
    state.checkedAt = now();
    state.status = 'available';
    writeSaved();
    return status();
  }

  async function check({ force = false } = {}) {
    if (!force && state.checkedAt > 0 && now() - state.checkedAt < checkIntervalMs) {
      return status();
    }
    if (checking) return checking;
    checking = runCheck().catch((e) => {
      const msg = e instanceof Failure ? e.message : 'Could not check for updates right now.';
      // The signature was right and it is not newer: this is the newest one, not a fault.
      if (/^Update stopped: version \S+ is not newer/.test(msg)) {
        Object.assign(state, { available: null, checkedAt: now(), status: 'up_to_date', error: '', message: 'You have the latest version.' });
        writeSaved();
        return status();
      }
      // An older/equal version reported by /releases/latest means nothing newer is published when signature is valid,
      // but if an attacker sends an older version manifest we surface the refusal clearly.
      state.status = 'error';
      state.error = msg;
      state.message = msg;
      if (!force) state.checkedAt = now();
      writeSaved();
      if (force) throw e instanceof Failure ? e : new Failure(409, msg);
      return status();
    }).finally(() => {
      checking = null;
    });
    return checking;
  }

  function later() {
    if (state.available?.version) {
      state.dismissedVersion = state.available.version;
      writeSaved();
    }
    return status();
  }

  async function apply({ wait = false, waitMs = 120_000, pollMs = 500 } = {}) {
    if (env.CREW_RUN) {
      throw new Failure(403, 'Updates are only started by your own click.');
    }
    if (!state.available) {
      throw new Failure(409, 'There is no newer version ready to install.');
    }
    // Re-verify cached signed manifest right before acting.
    const verified = verifyManifest(
      Buffer.from(state.available.manifestRaw, 'base64'),
      state.available.sigRaw,
      { publicKey, currentVersion, expectedRepo: repo },
    );
    if (platform !== 'win32') {
      return {
        ok: true,
        mode: 'prompt',
        version: verified.version,
        tag: verified.tag,
        prompt: macUpdatePrompt({ version: verified.version, tag: verified.tag, repo }),
      };
    }
    if (applying) {
      return { ok: false, status: 'busy', running: 0, message: 'An update is already running.' };
    }
    // Never cut off a running agent: wait or ask.
    let busyState = await isBusy();
    if (busyState?.busy) {
      if (!wait) {
        return {
          ok: false,
          status: 'busy',
          running: busyState.running || 1,
          message: 'An agent is still working. Wait until it finishes, or choose Update when idle.',
        };
      }
      const deadline = now() + waitMs;
      while (busyState?.busy && now() < deadline) {
        await new Promise((r) => setTimeout(r, pollMs));
        busyState = await isBusy();
      }
      if (busyState?.busy) {
        return {
          ok: false,
          status: 'busy',
          running: busyState.running || 1,
          message: 'An agent is still working. Nothing was stopped or updated.',
        };
      }
    }
    if (applying) return { ok: false, status: 'busy', running: 0, message: 'An update is already running.' };
    const zipInfo = state.available?.windowsZip;
    const signed = verified.files.find((f) => f.name === WINDOWS_ZIP_NAME);
    if (!signed || !zipInfo || signed.size !== zipInfo.size || signed.sha256 !== zipInfo.sha256) {
      throw new Failure(409, 'This release does not have a verified Windows package. Nothing was installed.');
    }
    applying = true;
    state.status = 'downloading';
    state.error = '';
    const stagingDir = path.join(configDir || fs.mkdtempSync(path.join(path.dirname('.'), 'crew-upd-')), 'updates', `staging-${verified.version}`);
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.mkdirSync(stagingDir, { recursive: true });
      const zipPath = path.join(stagingDir, WINDOWS_ZIP_NAME);
      await fetchWithSafeRedirects(zipInfo.url, {
        allowedHosts,
        allowHttp,
        requirePathPrefix: downloadPrefix,
        maxBytes: zipInfo.size,
        destPath: zipPath,
        timeoutMs: 300_000,
      });
      await verifyFileSum(zipPath, zipInfo);
      state.status = 'installing';
      const applyFn = applyWindows ?? (await import('../windows/update-runner.mjs')).runDetachedUpdate;
      const result = await applyFn({
        zipPath,
        stagingDir,
        manifest: verified,
        sha256: zipInfo.sha256,
        installDir: env.CREW_INSTALL_DIR || path.dirname(configDir || '.'),
      });
      state.status = result?.rolledBack ? 'rolled_back' : 'installed';
      state.message = result?.message || `Updated to version ${verified.version}.`;
      state.error = result?.rolledBack ? state.message : '';
      return { ok: !result?.rolledBack, ...result };
    } catch (e) {
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
      const msg = e instanceof Failure ? e.message : 'The update could not be installed. The current version was left untouched.';
      state.status = 'error';
      state.error = msg;
      state.message = msg;
      throw e instanceof Failure ? e : new Failure(409, msg);
    } finally {
      applying = false;
    }
  }

  function start() {
    if (timer) return;
    if (now() - state.checkedAt >= checkIntervalMs) {
      check({ force: false }).catch(() => {});
    }
    timer = setInterval(() => {
      check({ force: false }).catch(() => {});
    }, checkIntervalMs);
    timer.unref?.();
  }

  function close() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { status, check, later, apply, start, close };
}
