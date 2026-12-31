// Computer-side approval classifier for the Telegram Mini App (docs/TELEGRAM.md).
// Fail-closed: only clearly harmless reading, tests, and builds inside the project folder
// return { risky: false }. Everything unknown, ambiguous, chained, or dangerous returns { risky: true }.
import crypto from 'node:crypto';

const BIDI_OR_CTRL = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SHELL_META = /[;&|`$<>\n\r]|\\$/m;
const SECRET_HINT = /(?:^|[\/\\\s=:'"])(?:\.env(?:\.[a-z0-9_-]+)?|\.ssh|\.gnupg|\.aws|\.config|\.npmrc|\.netrc|id_rsa|id_ed25519|id_ecdsa|keychain|telegram\.json|telegram-relay\.json|auth\.json|credentials(?:\.json)?|secrets?(?:\.[a-z0-9_-]+)?|cookies?(?:\.[a-z0-9_-]+)?|private[_-]?key|.*\.pem|.*\.key|.*\.p12|.*\.pfx)(?:$|[\/\\\s=:'"])/i;
const SECRET_WORD = /\b(?:password|passwd|api[_-]?key|bot[_-]?token|access[_-]?token|secret[_-]?key|private[_-]?key|client[_-]?secret|bearer)\b/i;
const OUTSIDE_PATH = /(?:^|[\s=:'"])(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|%APPDATA%|%LOCALAPPDATA%|\\\\|[A-Za-z]:\\|\.\.(?:[\/\\]|$))/i;
const ABS_PATH = /(?:^|[\s=:'"])\/(?!dev\/null\b)/;

const DANGEROUS_ARGS = /\b(?:--delete|-delete|-exec|-execdir|-ok|-okdir|-fprint\w*|eval|exec|source|sudo|su|doas|runas|chmod|chown|chgrp|rm|rmdir|unlink|shred|mv|dd|mkfs|kill|pkill|killall|curl|wget|nc|netcat|socat|ssh|scp|sftp|rsync|ftp|telnet|upload|publish|deploy|login|push|install|uninstall|add|remove|crontab|launchctl|systemctl)\b/i;

const HARMLESS_PATTERNS = [
  // Reading files / inspecting workspace
  /^(?:ls|pwd|wc|head|tail|cat|grep|rg|tree|stat|file)(?:\s|$)/,
  /^find(?:\s|$)/,
  /^echo\s+[^;&|`$<>]+$/,
  // Read-only git commands (no push, reset, clean, checkout, rebase, delete)
  /^git\s+(?:status|diff|log|show|ls-files|rev-parse)(?:\s|$)/,
  /^git\s+branch(?:\s+(?:--list|-l|--show-current|-a|-r|--all|--remotes|-v|-vv))*\s*$/,
  // Tests and builds inside the project folder
  /^node\s+--test(?:\s|$)/,
  /^node\s+--check(?:\s|$)/,
  /^npm\s+(?:test|t)(?:\s|$)/,
  /^npm\s+run\s+(?:test|build|lint|check|typecheck|format:check)(?:\s|$)/,
  /^pnpm\s+(?:test|build|lint|check|typecheck)(?:\s|$)/,
  /^pnpm\s+run\s+(?:test|build|lint|check|typecheck)(?:\s|$)/,
  /^yarn\s+(?:test|build|lint|check|typecheck)(?:\s|$)/,
  /^pytest(?:\s|$)/,
  /^go\s+(?:test|vet|build)(?:\s|$)/,
  /^cargo\s+(?:test|build|check|clippy)(?:\s|$)/,
  /^swift\s+(?:test|build)(?:\s|$)/,
  /^swiftc\s+-frontend\s+-parse(?:\s|$)/,
  /^(?:npx\s+)?tsc(?:\s+--noEmit)?(?:\s|$)/,
  /^vitest(?:\s+run)?(?:\s|$)/,
  /^jest(?:\s|$)/,
  /^mocha(?:\s|$)/,
  /^make\s+(?:test|build|check|lint)(?:\s|$)/,
];

const HARMLESS_READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS']);
const FORBIDDEN_FLAGS = /(?:^|\s)(?:-[ec]|--eval|--exec|--output|--out-?dir|-o|--fix|--write|-i|--in-place|--force|-f|-D|-d|-m|--delete|--push|--upload)(?:\s|=|$)/i;

/** Stable SHA-256 fingerprint of every field the person reviews before approving. */
export function approvalFingerprint(approval) {
  if (!approval || typeof approval !== 'object') return '';
  const canonical = JSON.stringify([
    'crew-approval-v1',
    String(approval.id || ''),
    String(approval.title || ''),
    String(approval.detail || ''),
    String(approval.note || ''),
    String(approval.tool || ''),
    String(approval.project || ''),
    String(approval.cwd || ''),
    Boolean(approval.truncated),
    Boolean(approval.plan),
    Array.isArray(approval.questions) ? approval.questions : [],
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function checkTextSafe(text) {
  if (typeof text !== 'string') return false;
  if (BIDI_OR_CTRL.test(text)) return false;
  return true;
}

/**
 * Decide on the computer whether an approval is clearly harmless or risky.
 * Never trusts any `risky` / `safe` flag sent by a client.
 */
export function classifyApproval(approval, { projectDirs = [] } = {}) {
  const fingerprint = approvalFingerprint(approval);
  const risky = (reason) => ({ risky: true, reason, fingerprint });
  const harmless = (reason) => ({ risky: false, reason, fingerprint });

  if (!approval || typeof approval !== 'object' || !approval.id) return risky('Unknown request');
  if (approval.truncated !== false) return risky('Request text is cut off');
  if (approval.plan) return risky('Plans must be approved on your computer');
  if (!checkTextSafe(String(approval.title || ''))) return risky('Request contains hidden characters');
  if (!checkTextSafe(String(approval.note || ''))) return risky('Request contains hidden characters');

  // Questions may accompany actions and are not in the harmless-action contract.
  if (Array.isArray(approval.questions) && approval.questions.length > 0) {
    return risky('Answer this on your computer');
  }

  const detail = String(approval.detail || '').trim();
  if (!detail) return risky('No command text to check');
  if (!checkTextSafe(detail)) return risky('Request contains hidden characters');
  if (detail.length > 1000) return risky('Command is too long to verify safely');

  // Explicit read-only tools whose detail is just a path inside the project.
  const toolName = String(approval.tool || '');
  if (HARMLESS_READ_TOOLS.has(toolName)) {
    if (SHELL_META.test(detail) || OUTSIDE_PATH.test(detail) || SECRET_HINT.test(detail) || SECRET_WORD.test(detail)) {
      return risky('Reads outside the project or near secrets');
    }
    if (ABS_PATH.test(detail) && !isInsideProject(detail, projectDirs)) {
      return risky('Path is outside the project folder');
    }
    return harmless('Read-only tool inside project');
  }

  // The public approval snapshot does not currently identify the originating tool
  // or its working directory. Do not infer either from text supplied by an agent.
  if (toolName !== 'Bash' || !approval.cwd || !isInsideProject(approval.cwd, projectDirs)) {
    return risky('Tool or project folder cannot be verified');
  }

  // Shell commands: reject chaining, redirection, substitution, hidden chars, secrets, outside paths.
  if (SHELL_META.test(detail)) return risky('Shell chain or redirection');
  if (OUTSIDE_PATH.test(detail)) return risky('Path outside the project folder');
  if (SECRET_HINT.test(detail) || SECRET_WORD.test(detail)) return risky('Touches secrets or credentials');
  if (DANGEROUS_ARGS.test(detail)) return risky('Potentially destructive or network command');
  if (FORBIDDEN_FLAGS.test(detail)) return risky('Option could modify, delete, or execute code');

  // Reject any absolute path unless it clearly lies inside a known project directory.
  const tokens = detail.split(/\s+/);
  for (const tok of tokens) {
    const clean = tok.replace(/^['"]|['"]$/g, '').replace(/^[A-Za-z0-9_-]+=/, '');
    if (clean.startsWith('/') && clean !== '/dev/null') {
      if (!isInsideProject(clean, projectDirs)) return risky('Path outside the project folder');
    }
  }

  // Unknown options can invoke programs, write files, change directories, or fetch data.
  // Only these argument shapes are recognized; everything else needs the computer.
  const known = /^(?:pwd|git status|git diff --stat|npm test|npm run build|swift test(?: --filter [A-Za-z0-9_]+)?|cargo check)$/;
  if (!known.test(detail)) return risky('Command arguments cannot be verified safely');

  // Extra strict check for `npx tsc` (allow only plain `npx tsc --noEmit` or `npx tsc`).
  if (/^npx\s+/.test(detail) && !/^npx\s+tsc(?:\s+--noEmit)?(?:\s+[A-Za-z0-9_./-]+)*$/.test(detail)) {
    return risky('npx runs packages that may install or fetch code');
  }

  // Positive allowlist match required.
  if (!HARMLESS_PATTERNS.some((re) => re.test(detail))) {
    return risky('Command is not on the harmless list');
  }

  return harmless('Reading, test, or build in project');
}

function isInsideProject(candidate, projectDirs) {
  if (!Array.isArray(projectDirs) || projectDirs.length === 0) return false;
  const clean = String(candidate).replace(/\\/g, '/');
  if (clean.includes('..')) return false;
  return projectDirs.some((dir) => {
    const base = String(dir || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!base || !base.startsWith('/')) return false;
    return clean === base || clean.startsWith(`${base}/`);
  });
}

/** Annotate a state snapshot with computer-computed risk and fingerprint for each approval. */
export function annotateApprovals(stateBody, { projectDirs = [] } = {}) {
  if (!stateBody || typeof stateBody !== 'object' || !Array.isArray(stateBody.approvals)) {
    return { body: stateBody, shown: new Map() };
  }
  const shown = new Map();
  const approvals = stateBody.approvals.map((a) => {
    const check = classifyApproval(a, { projectDirs });
    if (a?.id) shown.set(String(a.id), check.fingerprint);
    return {
      ...a,
      // No phone allow until the reviewed text and action can be checked atomically.
      risky: true,
      riskyReason: 'Allow this on your computer',
      approvalHash: check.fingerprint,
    };
  });
  return { body: { ...stateBody, approvals }, shown };
}
