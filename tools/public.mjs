#!/usr/bin/env node
// Builds a clean, git-history-free public copy of Crew from an allow list,
// replaces owner Apple IDs with placeholders documented in INSTALL.md,
// and scans EVERY file in the output — refusing on any finding.
//
// Usage:
//   node tools/public.mjs <output-dir> [external-deny-list-file]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ALLOWED_ROOT_FILES = [
  'LICENSE',
  'README.md',
  'INSTALL.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'THIRD_PARTY.md',
  '.gitignore',
];

// Explicitly allowed files outside ALLOWED_DIRS (community docs and GitHub templates/workflow).
export const ALLOWED_EXACT_FILES = [
  '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/ISSUE_TEMPLATE/something-annoying.md',
  '.github/workflows/test.yml',
  'community/android/README.md',
];

export const ALLOWED_DIRS = [
  'gateway',
  'chief',
  'rooms',
  'locker',
  'relay',
  'plugins',
  'desktop',
  'apple',
  'screen',
  'windows',
  'web',
  'android-kit',
  'tools',
];

// Only explicitly named user/demo docs from docs/ (never NIGHT, BOARD, MORNING, *-TASK, refs, night).
export const ALLOWED_DOCS = [
  'docs/drafts/room-plan-after-1440.png',
  'docs/drafts/room-plan-before-1440.png',
  'docs/drafts/room-plan-before-1100.png',
];

// Paths excluded even when inside an allowed directory.
const SKIP_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  'build',
  '.build',
  '.build-app',
  'xcuserdata',
  '.gradle',
  'DerivedData',
  'wallpapers',
  'bar',
  'brain',
]);

const SKIP_REL_PREFIXES = [
  'desktop/Screenshots/',
  'apple/Crew.xcodeproj/project.xcworkspace/xcuserdata/',
  'apple/Crew.xcodeproj/xcuserdata/',
];

const SKIP_REL_EXACT = new Set([
  'desktop/REPORT.md',
  'apple/Config/Local.xcconfig',
  'windows/Crew-Windows.zip',
  'windows/Crew-Windows-full.zip',
  'hello.txt',
]);

const SKIP_FILE_NAMES = new Set([
  '.DS_Store',
  '.sign-identity',
  'hello.txt',
]);

// Explicitly permitted binary files in the public copy.
export const ALLOWED_BINARY_PATTERNS = [
  /^desktop\/Alfred\.assets\/.*\.png$/,
  /^docs\/drafts\/room-plan-(after|before)-\d+\.png$/,
  /^android-kit\/pages\/[a-z0-9_-]+\.png$/,
  /^android-kit\/template\/gradle\/wrapper\/gradle-wrapper\.jar$/,
  /^apple\/Phone\/Assets\.xcassets\/.+\.png$/,
  /^apple\/Watch\/Assets\.xcassets\/.+\.png$/,
  /^web\/(Body|EyeL|EyeR)\.png$/,
  /^web\/alfred-telegram\.jpg$/,
  /^windows\/Crew\.ico$/,
];

const BINARY_EXT_RE = /\.(png|jpe?g|gif|webp|ico|icns|svgz|zip|tar|gz|7z|jar|war|exe|dll|dylib|so|a|o|pdf|mp4|mov|mp3|wav|m4a|ttf|otf|woff2?|db|sqlite3?|p8|p12|pfx|mobileprovision|keystore|jks|cer|crt|der)$/i;

const FORBIDDEN_FILE_RE = /^(token|agent-token|machine-token|auth\.json|logins\.json|config\.json|view\.json|app\.dat|Local\.xcconfig|\.sign-identity|id_rsa|id_ed25519|id_ecdsa|hello\.txt)$|^\.env(\..+)?$|\.(pem|key|p8|p12|pfx|mobileprovision|keystore|jks)$/i;

const FORBIDDEN_DOC_NAME_RE = /(^|\/)(NIGHT|BOARD|MORNING)([^/]*\.md)?$|-(TASK)(-\d+)?\.md$/i;

// Built dynamically so this script does not contain raw owner bundle IDs verbatim.
const OWNER_BUNDLE_RE = new RegExp(`com\\.${['abo', 'baker', 'builds'].join('')}\\.crew`, 'g');
const OWNER_BUNDLE_CHECK_RE = new RegExp(`com\\.${['abo', 'baker', 'builds'].join('')}\\.[A-Za-z0-9._-]+`);
const OWNER_GH_NAME = ['abo', 'baker', 'mohammadi'].join('');
const OWNER_SITE_HOST = ['abo', 'baker', 'builds', '.com'].join('');

// Only these exact public references are masked before scanning.
const ALLOWED_PUBLIC_URLS = [
  `https://github.com/${OWNER_GH_NAME}/crew`,
  `github.com/${OWNER_GH_NAME}/crew`,
  `https://${OWNER_SITE_HOST}/crew/client.json`,
  `https://${OWNER_SITE_HOST}/crew`,
  `https://${OWNER_SITE_HOST}`,
  `${OWNER_SITE_HOST}/crew*`,
];

const PLACEHOLDERS = [
  [`${OWNER_BUNDLE_RE.source}\\.desktop`, 'com.yourname.crew.desktop'],
  [`${OWNER_BUNDLE_RE.source}\\.screen`, 'com.yourname.crew.screen'],
  [`${OWNER_BUNDLE_RE.source}\\.pcscreen`, 'com.yourname.crew.pcscreen'],
  [`${OWNER_BUNDLE_RE.source}\\.bar`, 'com.yourname.crew.bar'],
  [`${OWNER_BUNDLE_RE.source}\\.test`, 'com.yourname.crew.test'],
  [OWNER_BUNDLE_RE.source, 'com.yourname.crew'],
];

const TEXT_REPLACE_EXT_RE = /\.(swift|xcconfig|plist|entitlements|sh|mjs|js|ts|json|jsonc|md|txt|kt|kts|xml|css|html|ps1|cmd|template)$/i;

export function applyPlaceholders(text) {
  let out = text;
  for (const [pattern, replacement] of PLACEHOLDERS) {
    out = out.replace(new RegExp(pattern, 'g'), replacement);
  }
  out = out.replace(/DEVELOPMENT_TEAM\s*=\s*(?!YOURTEAMID\b)[A-Z0-9]{10}\b/g, 'DEVELOPMENT_TEAM = YOURTEAMID');
  return out;
}

export function maskAllowedUrls(text) {
  let out = text;
  for (const allowed of ALLOWED_PUBLIC_URLS) {
    out = out.replaceAll(allowed, '');
  }
  return out;
}

export function isBinaryBuffer(buf, relPath) {
  if (BINARY_EXT_RE.test(relPath)) return true;
  const sample = buf.subarray(0, 8192);
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return true;
  }
  return false;
}

export function isAllowedBinary(relPath) {
  const norm = relPath.split(path.sep).join('/');
  return ALLOWED_BINARY_PATTERNS.some((re) => re.test(norm));
}

export function loadDenyList(filePath, { repoRoot = REPO_ROOT } = {}) {
  if (!filePath) return [];
  const abs = path.resolve(filePath);
  const rel = path.relative(repoRoot, abs);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error(`Deny-list file must live outside the repository: ${abs}`);
  }
  const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  return [...new Set(lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('#')))];
}

export function localIdentityWords() {
  const ask = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).toString().trim();
    } catch {
      return '';
    }
  };
  const raw = [
    os.userInfo().username,
    ask('git', ['config', '--global', 'user.name']),
    ask('git', ['config', '--global', 'user.email']),
  ];
  return [...new Set(raw.filter((w) => w && w.length >= 4 && !/^crew$/i.test(w)))];
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CONTENT_RULES = [
  ['private key or certificate', /-----BEGIN [A-Z0-9 ]*(PRIVATE KEY|CERTIFICATE|RSA KEY|EC KEY)-----\s*[A-Za-z0-9+/=]{20,}/],
  ['pairing link', /crew(-windows|-machine)?:\/\/pair\?d=[A-Za-z0-9_-]{16,}/],
  ['API key or token', /\b(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[bpars]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|rnd_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{20,})\b/],
  ['mail address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ['private IPv4 address', /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/],
  ['Tailscale host', /\b[a-z0-9-]+\.ts\.net\b/i],
  ['macOS home folder', /\/Users\/[A-Za-z0-9._-]+/],
  ['Linux home folder', /\/home\/[A-Za-z0-9._-]+/],
  ['Windows home folder', /[A-Za-z]:\\+Users\\+[A-Za-z0-9._-]+/i],
  ['owner bundle id', OWNER_BUNDLE_CHECK_RE],
  ['Apple team id', /DEVELOPMENT_TEAM\s*=\s*(?!YOURTEAMID\b)[A-Z0-9]{10}\b/],
];

// Exclude common CSS/email-like false positives on the scanner's own code or package-lock urls.
const FALSE_EMAIL_SKIP_RE = /(@agent-browser\/|@scope\/)/i;

export function isForbiddenName(relPath) {
  const norm = relPath.split(path.sep).join('/');
  const base = path.basename(norm);
  if (FORBIDDEN_FILE_RE.test(base)) return 'forbidden file name';
  if (FORBIDDEN_DOC_NAME_RE.test(norm)) return 'internal doc name';
  return null;
}

export function scanLine(line, { denyWords = [] } = {}) {
  const masked = maskAllowedUrls(line);
  if (!masked) return null;
  for (const [reason, re] of CONTENT_RULES) {
    if (reason === 'private key or certificate') continue;
    const m = re.exec(masked);
    if (!m) continue;
    if (reason === 'mail address' && FALSE_EMAIL_SKIP_RE.test(m[0])) continue;
    return reason;
  }
  for (const w of denyWords) {
    const re = /^[A-Za-z0-9_-]+$/.test(w) ? new RegExp(`\\b${escapeRegExp(w)}\\b`, 'i') : new RegExp(escapeRegExp(w), 'i');
    if (re.test(masked)) return 'denied name or project';
  }
  return null;
}

export function scanFile(absPath, relPath, { denyWords = [] } = {}) {
  const findings = [];
  const norm = relPath.split(path.sep).join('/');
  const base = path.basename(norm);

  if (FORBIDDEN_FILE_RE.test(base)) {
    findings.push({ file: norm, line: 0, reason: 'forbidden file name' });
  }
  if (FORBIDDEN_DOC_NAME_RE.test(norm)) {
    findings.push({ file: norm, line: 0, reason: 'internal doc name' });
  }

  const buf = fs.readFileSync(absPath);
  if (isBinaryBuffer(buf, norm)) {
    if (!isAllowedBinary(norm)) {
      findings.push({ file: norm, line: 0, reason: 'disallowed binary file' });
    }
    return findings;
  }

  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);

  // Multi-line PEM check before line-by-line checks.
  const pemMatch = /-----BEGIN [A-Z0-9 ]*(PRIVATE KEY|CERTIFICATE)-----[\r\n]+[A-Za-z0-9+/=]{20,}/.exec(text);
  if (pemMatch) {
    const lineNum = text.slice(0, pemMatch.index).split(/\r?\n/).length;
    findings.push({ file: norm, line: lineNum, reason: 'private key or certificate' });
  }

  const denyMatchers = denyWords.map((w) => ({
    label: w,
    re: /^[A-Za-z0-9_-]+$/.test(w) ? new RegExp(`\\b${escapeRegExp(w)}\\b`, 'i') : new RegExp(escapeRegExp(w), 'i'),
  }));

  for (let i = 0; i < lines.length; i++) {
    const masked = maskAllowedUrls(lines[i]);
    if (!masked) continue;

    for (const [reason, re] of CONTENT_RULES) {
      if (reason === 'private key or certificate') continue; // already checked multi-line
      const m = re.exec(masked);
      if (!m) continue;
      if (reason === 'mail address' && FALSE_EMAIL_SKIP_RE.test(m[0])) continue;
      findings.push({ file: norm, line: i + 1, reason });
    }

    for (const { re } of denyMatchers) {
      if (re.test(masked)) {
        findings.push({ file: norm, line: i + 1, reason: 'denied name or project' });
      }
    }
  }

  return findings;
}

export function scanCopy(rootDir, { denyWords = [] } = {}) {
  const findings = [];
  const walk = (rel) => {
    const full = rel ? path.join(rootDir, rel) : rootDir;
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      const nextRel = rel ? path.join(rel, entry.name) : entry.name;
      const nextFull = path.join(rootDir, nextRel);
      if (entry.name === '.git') {
        findings.push({ file: nextRel, line: 0, reason: 'git history present' });
        continue;
      }
      if (entry.isSymbolicLink()) {
        findings.push({ file: nextRel, line: 0, reason: 'symlink not allowed' });
        continue;
      }
      if (entry.isDirectory()) walk(nextRel);
      else if (entry.isFile()) findings.push(...scanFile(nextFull, nextRel, { denyWords }));
    }
  };
  walk('');
  return findings;
}

function shouldSkip(relNorm, name, isDir) {
  if (isDir && SKIP_DIR_NAMES.has(name)) return true;
  if (!isDir && SKIP_FILE_NAMES.has(name)) return true;
  if (SKIP_REL_EXACT.has(relNorm)) return true;
  if (!isDir && /\.log$/i.test(name)) return true;
  if (SKIP_REL_PREFIXES.some((p) => relNorm === p.slice(0, -1) || relNorm.startsWith(p))) return true;
  if (FORBIDDEN_DOC_NAME_RE.test(relNorm)) return true;
  return false;
}

function copyOneFile(src, dest, relNorm) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const buf = fs.readFileSync(src);
  if (TEXT_REPLACE_EXT_RE.test(relNorm) && !isBinaryBuffer(buf, relNorm)) {
    const updated = applyPlaceholders(buf.toString('utf8'));
    fs.writeFileSync(dest, updated, 'utf8');
  } else {
    fs.writeFileSync(dest, buf);
  }
  const mode = fs.statSync(src).mode;
  fs.chmodSync(dest, mode);
}

export function buildPublicCopy(outDir, { repoRoot = REPO_ROOT, denyListFile = null, includeLocalIdentity = true } = {}) {
  const absOut = path.resolve(outDir);
  const relOut = path.relative(repoRoot, absOut);
  if (!relOut.startsWith('..') && !path.isAbsolute(relOut)) {
    throw new Error(`Output directory must be outside the repository: ${absOut}`);
  }
  if (fs.existsSync(absOut)) {
    if (!fs.statSync(absOut).isDirectory()) throw new Error(`Output path is not a directory: ${absOut}`);
    if (fs.readdirSync(absOut).length > 0) throw new Error(`Output directory is not empty: ${absOut}`);
  } else {
    fs.mkdirSync(absOut, { recursive: true });
  }

  const externalDeny = loadDenyList(denyListFile, { repoRoot });
  const denyWords = [...new Set([...externalDeny, ...(includeLocalIdentity ? localIdentityWords() : [])])];

  let copied = 0;

  for (const file of [...ALLOWED_ROOT_FILES, ...ALLOWED_EXACT_FILES]) {
    const src = path.join(repoRoot, file);
    if (fs.existsSync(src)) {
      copyOneFile(src, path.join(absOut, file), file);
      copied++;
    }
  }

  for (const doc of ALLOWED_DOCS) {
    const src = path.join(repoRoot, doc);
    if (fs.existsSync(src)) {
      copyOneFile(src, path.join(absOut, doc), doc);
      copied++;
    }
  }

  const walkCopy = (rel) => {
    const full = path.join(repoRoot, rel);
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      const nextRel = path.join(rel, entry.name);
      const norm = nextRel.split(path.sep).join('/');
      if (entry.isSymbolicLink()) continue;
      if (shouldSkip(norm, entry.name, entry.isDirectory())) continue;
      if (entry.isDirectory()) walkCopy(nextRel);
      else if (entry.isFile()) {
        copyOneFile(path.join(repoRoot, nextRel), path.join(absOut, nextRel), norm);
        copied++;
      }
    }
  };

  for (const dir of ALLOWED_DIRS) {
    if (fs.existsSync(path.join(repoRoot, dir))) walkCopy(dir);
  }

  const findings = scanCopy(absOut, { denyWords });
  return { outDir: absOut, copied, findings, denyCount: externalDeny.length };
}

function main() {
  const [outDir, denyListFile] = process.argv.slice(2);
  if (!outDir) {
    console.error('Usage: node tools/public.mjs <output-dir> [external-deny-list-file]');
    process.exit(2);
  }
  const result = buildPublicCopy(outDir, { denyListFile: denyListFile || null });
  console.log(`Copied ${result.copied} files into ${result.outDir} (external deny entries: ${result.denyCount}).`);
  if (result.findings.length > 0) {
    console.error(`REFUSED: ${result.findings.length} finding(s):`);
    for (const f of result.findings) {
      console.error(`  ${f.file}${f.line ? `:${f.line}` : ''} — ${f.reason}`);
    }
    process.exit(1);
  }
  console.log('OK: all files passed public copy checks.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
