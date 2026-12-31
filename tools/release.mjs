#!/usr/bin/env node
// Prepares a signed Crew release in an output folder outside the repository.
// It makes: the clean public copy (tools/public.mjs), the Windows zip, crew-manifest.json,
// crew-manifest.sig (Ed25519, private key kept only in the owner's macOS Keychain), and RELEASE_NOTES.md.
// It prints the exact commands for the owner's OK and publishes NOTHING by itself.
//
// Usage:
//   node tools/release.mjs --init-key
//   node tools/release.mjs --version 0.2.0 --out /path/outside/repo [--runtime /path/to/win-node] [--changes "a|b|c"] [--deny-list /path/to/deny.txt]
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildPublicCopy } from './public.mjs';
import { UPDATE_REPO, parseVersion } from '../gateway/update.mjs';
import { FILES, copyFiles, copyServer } from '../windows/install.mjs';
import { checkRuntime, refusals } from '../windows/pack.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KEYCHAIN_SERVICE = 'crew-release-ed25519';
export const KEYCHAIN_ACCOUNT = 'abobakermohammadi';

export function exportPublicKeyB64(keyObj) {
  const pub = keyObj.type === 'public' ? keyObj : crypto.createPublicKey(keyObj);
  return pub.export({ format: 'der', type: 'spki' }).toString('base64');
}

function loadPrivateFromB64(b64) {
  const der = Buffer.from(String(b64).trim(), 'base64');
  const key = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Keychain key is not Ed25519.');
  return key;
}

/** Reads or creates the Ed25519 signing key in the owner's macOS Keychain via stdin (never printed, never in argv). */
export function macKeychainStore({ service = KEYCHAIN_SERVICE, account = KEYCHAIN_ACCOUNT, run = execFileSync } = {}) {
  return {
    get() {
      try {
        const raw = run('security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 10_000,
        }).toString('utf8').trim();
        return raw ? loadPrivateFromB64(raw) : null;
      } catch {
        return null;
      }
    },
    ensure() {
      const existing = this.get();
      if (existing) return { privateKey: existing, publicKeyB64: exportPublicKeyB64(existing), created: false };
      if (process.platform !== 'darwin') {
        throw new Error('Generating the release key requires macOS Keychain.');
      }
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
      const privB64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
      // Pass via `security -i` stdin so the private key never appears in process arguments or terminal output.
      run('security', ['-i'], {
        input: `add-generic-password -U -s ${service} -a ${account} -w ${privB64}\n`,
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 10_000,
      });
      return { privateKey, publicKeyB64: exportPublicKeyB64(publicKey), created: true };
    },
  };
}

export function sha256Of(filePath) {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return { size: buf.length, sha256: hash.digest('hex') };
}

export function buildManifest({ version, repo = UPDATE_REPO, changes = [], filePaths = [] }) {
  if (!parseVersion(version)) throw new Error(`Invalid version: ${version}. Use X.Y.Z.`);
  const cleanChanges = changes.map((c) => String(c).replace(/[\r\n\t]+/g, ' ').trim()).filter(Boolean).slice(0, 3);
  const files = filePaths.map((p) => {
    const name = path.basename(p);
    const { size, sha256 } = sha256Of(p);
    return { name, size, sha256 };
  });
  return {
    version: String(version).replace(/^v/, ''),
    repo,
    tag: `v${String(version).replace(/^v/, '')}`,
    changes: cleanChanges,
    files,
  };
}

export function signManifestBytes(manifestBytes, privateKey) {
  return crypto.sign(null, manifestBytes, privateKey).toString('base64');
}

export function formatReleaseNotes(manifest) {
  const bullets = manifest.changes.length
    ? manifest.changes.map((c) => `- ${c}`)
    : ['- General improvements and fixes.'];
  const fileLines = manifest.files.map((f) => `- \`${f.name}\` (${f.size} bytes, sha256: \`${f.sha256}\`)`);
  return [
    `# Crew ${manifest.tag}`,
    '',
    '## What changed',
    ...bullets,
    '',
    '## Files',
    ...fileLines,
    '',
    '## How to update',
    '- **Windows**: click **Update** in Crew when the quiet line appears (or Settings → About → Check now).',
    '- **Mac**: click **Update** in Crew to copy the prompt for your agent. It gets this release source, builds with `desktop/build.sh`, and swaps with `desktop/swap.sh`.',
    '',
  ].join('\n');
}

export function printCommands({ releaseDir, sourceDir, tag, repo = UPDATE_REPO, assets = [] }) {
  const assetList = assets.map((a) => JSON.stringify(a)).join(' \\\n  ');
  return [
    '# Nothing was published. Review the files above, then run these yourself if they look good:',
    `# 1. Inspect the clean public copy in: ${sourceDir}`,
    `# 2. Push the clean public copy to ${repo} and tag ${tag}:`,
    `cd ${JSON.stringify(sourceDir)}`,
    `git status && git tag ${tag}`,
    `git push origin main ${tag}`,
    `# 3. Create the published GitHub Release (not a draft):`,
    `gh release create ${tag} --repo ${repo} --title "Crew ${tag}" --notes-file ${JSON.stringify(path.join(releaseDir, 'RELEASE_NOTES.md'))} \\`,
    `  ${assetList}`,
  ].join('\n');
}

function packWindowsTo(destZip, { repoRoot = REPO_ROOT, runtime = null } = {}) {
  const winDir = path.join(repoRoot, 'windows');
  if (runtime) checkRuntime(runtime);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-release-win-'));
  try {
    copyFiles(winDir, stage);
    copyServer(winDir, stage);
    const extra = ['server'];
    if (runtime) {
      fs.mkdirSync(path.join(stage, 'runtime'), { recursive: true });
      for (const f of ['node.exe', 'LICENSE']) fs.copyFileSync(path.join(runtime, f), path.join(stage, 'runtime', f));
      extra.push('runtime');
    }
    const bad = refusals(stage);
    if (bad.length) throw new Error('Windows package refused:\n' + bad.join('\n'));
    const archive = execFileSync('/usr/bin/zip', ['-qXr', '-', ...FILES, ...extra], { cwd: stage, maxBuffer: 1 << 30 });
    fs.mkdirSync(path.dirname(destZip), { recursive: true });
    fs.writeFileSync(destZip, archive);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export function prepareRelease({
  version,
  outDir,
  repoRoot = REPO_ROOT,
  runtime = null,
  changes = [],
  denyListFile = null,
  includeLocalIdentity = true,
  keyStore = macKeychainStore(),
  packWin = packWindowsTo,
  buildPublic = buildPublicCopy,
  repo = UPDATE_REPO,
} = {}) {
  if (!parseVersion(version)) throw new Error('Pass --version X.Y.Z.');
  if (!outDir) throw new Error('Pass --out <folder-outside-repo>.');
  const absOut = path.resolve(outDir);
  const rel = path.relative(repoRoot, absOut);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error(`Output folder must be outside the repository: ${absOut}`);
  }
  const sourceDir = path.join(absOut, 'source');
  const releaseDir = path.join(absOut, 'release');
  fs.mkdirSync(releaseDir, { recursive: true });

  const pubResult = buildPublic(sourceDir, { repoRoot, denyListFile, includeLocalIdentity });
  if (pubResult.findings.length > 0) {
    const lines = pubResult.findings.slice(0, 10).map((f) => `${f.file}${f.line ? `:${f.line}` : ''} — ${f.reason}`);
    throw new Error(`Public copy refused (${pubResult.findings.length} finding(s)):\n${lines.join('\n')}`);
  }

  const zipName = runtime ? 'Crew-Windows-full.zip' : 'Crew-Windows.zip';
  const zipPath = path.join(releaseDir, zipName);
  packWin(zipPath, { repoRoot, runtime });

  const manifest = buildManifest({ version, repo, changes, filePaths: [zipPath] });
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const { privateKey, publicKeyB64, created } = keyStore.ensure();
  const sigB64 = signManifestBytes(manifestBytes, privateKey);
  const ok = crypto.verify(null, manifestBytes, crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sigB64, 'base64'));
  if (!ok) throw new Error('Self-check failed: generated signature did not verify.');

  const manifestPath = path.join(releaseDir, 'crew-manifest.json');
  const sigPath = path.join(releaseDir, 'crew-manifest.sig');
  const notesPath = path.join(releaseDir, 'RELEASE_NOTES.md');
  fs.writeFileSync(manifestPath, manifestBytes);
  fs.writeFileSync(sigPath, sigB64 + '\n', 'utf8');
  fs.writeFileSync(notesPath, formatReleaseNotes(manifest), 'utf8');

  const assets = [zipPath, manifestPath, sigPath];
  const commands = printCommands({ releaseDir, sourceDir, tag: manifest.tag, repo, assets });
  return { sourceDir, releaseDir, manifest, publicKeyB64, created, assets, notesPath, commands, copied: pubResult.copied };
}

function parseArgs(argv) {
  const out = { initKey: false, changes: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--init-key') out.initKey = true;
    else if (a === '--version') out.version = argv[++i];
    else if (a === '--out') out.outDir = argv[++i];
    else if (a === '--runtime') out.runtime = argv[++i];
    else if (a === '--deny-list') out.denyListFile = argv[++i];
    else if (a === '--changes') out.changes = String(argv[++i] || '').split('|').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.initKey) {
    const { publicKeyB64, created } = macKeychainStore().ensure();
    console.log(created ? 'Created Ed25519 release key in macOS Keychain (private key was never printed).' : 'Found existing Ed25519 release key in macOS Keychain.');
    console.log('Paste this public key into UPDATE_PUBLIC_KEY in gateway/update.mjs:');
    console.log(publicKeyB64);
    return;
  }
  const res = prepareRelease(opts);
  if (res.created) {
    console.log('Created Ed25519 release key in macOS Keychain (private key was never printed).');
    console.log('Public key for UPDATE_PUBLIC_KEY in gateway/update.mjs:');
    console.log(res.publicKeyB64);
  }
  console.log(`Prepared ${res.manifest.tag} (${res.copied} public files) in ${res.releaseDir}`);
  console.log('');
  console.log(res.commands);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
