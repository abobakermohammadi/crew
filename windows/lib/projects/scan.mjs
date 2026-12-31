// What must never be pushed. Patterns from the owner's vault scanner (brain/scripts/secret_scan.py) plus a few.
// It reads every commit that would leave the machine, not just the last state, and it fails closed.
import { Failure } from '../errors.mjs';

const MAX = 48 << 20;

const PATTERNS = [
  ['an OpenAI or Anthropic key', /sk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{24,}/],
  ['a Telegram bot token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
  ['a GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{60,}/],
  ['an AWS key', /\b(?:AKIA|ABIA|ACCA|ASIA)[0-9A-Z]{16}\b/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['a Notion token', /\b(?:secret_[A-Za-z0-9]{32,}|ntn_[A-Za-z0-9]{40,})\b/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['a live Stripe or Resend key', /\b(?:[sr]k_live_[A-Za-z0-9]{20,}|whsec_[A-Za-z0-9]{24,}|re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,})\b/],
  ['a private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ['a password inside a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"$<{]+:[^\s/@'"$<{]{6,}@(?!localhost|127\.0\.0\.1)[A-Za-z0-9.-]+/i],
  ['a written-out secret', /(?:api[_-]?key|secret[_-]?key|auth[_-]?token|access[_-]?token|password)\s*[:=]\s*['"][A-Za-z0-9_.-]{20,}['"]/i],
];
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;
const BAD_FILE = /(^|\/)(\.env(\.(?!example|sample|template|dist)[\w.-]+)?|id_(rsa|ed25519|ecdsa)|credentials\.json|settings\.local\.json|[^/]+\.(pem|p8|p12|pfx|keystore|jks|mobileprovision))$/i;

/** The kind of secret in a line, or null. */
export function secretIn(line) {
  for (const [name, re] of PATTERNS) if (re.test(line)) return name;
  for (const m of line.matchAll(JWT)) {
    if (Buffer.from(m[1], 'base64url').toString().includes('service_role')) return 'a service-role key';
  }
  return null;
}

/** For text handed to another agent. */
export function maskSecrets(text) {
  return String(text).split('\n').map((l) => (secretIn(l) ? '[hidden secret]' : l)).join('\n');
}

/** Throws if any commit reachable from `sha` and not already on origin holds something secret or disallowed. */
export async function scanOutgoing(git, cwd, sha, { max = MAX, range = [sha, '--not', '--remotes=origin'], checkFile, checkLine, what = 'pushed' } = {}) {
  const r = await git.attempt(cwd, ['log', '--no-color', '--no-textconv', '--no-ext-diff', '--no-renames', '--text', '--unified=0',
    '--diff-merges=first-parent', '-p', '--format=%x01%h%n%B', ...range], { maxBuffer: max, timeout: 60_000 });
  const names = await git.attempt(cwd, ['log', '--no-renames', '--diff-merges=first-parent', '--diff-filter=AM', '--name-only', '-z', '--format=', ...range], { timeout: 60_000 });
  if (!r.ok || !names.ok) throw new Failure(409, `Could not check the commits for secrets (too much new work, or git failed). Nothing was ${what}.`);
  const shown = (f) => (secretIn(f) ? 'a file' : f.slice(-80));
  for (const f of names.stdout.split('\0').map((x) => x.replace(/^\n+/, '')).filter(Boolean)) {
    if (BAD_FILE.test(f)) throw new Failure(409, `Stopped: ${shown(f)} looks like a secrets file. Nothing was ${what}.`);
    const extra = checkFile?.(f);
    if (extra) throw new Failure(409, `Stopped: ${shown(f)} (${extra}). Nothing was ${what}.`);
  }
  let commit = '';
  let file = '';
  let inDiff = false, inHunk = false;
  let at = 0; // line number in the new file, or in the message
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('\x01')) {
      [commit, inDiff, at] = [line.slice(1), false, 0];
      continue;
    }
    if (line.startsWith('diff --git ')) {
      inDiff = true;
      inHunk = false;
      // "a/<path> b/<path>" with the same path twice, since renames are off.
      const rest = line.slice(11).replace(/"/g, '');
      file = rest.slice(rest.length / 2 + 2.5);
      at = 0;
      continue;
    }
    const hunk = inDiff && /^@@ -\S+ \+(\d+)/.exec(line);
    if (hunk) { inHunk = true; at = Number(hunk[1]) - 1; }
    const added = inDiff && line.startsWith('+') && (inHunk || !line.startsWith('+++ '));
    if (inDiff && !added) continue;
    at++;
    const content = inDiff ? line.slice(1) : line;
    const kind = secretIn(line) || checkLine?.(content);
    if (kind) {
      const where = inDiff ? `${shown(file)} line ${at}` : `line ${at} of the message`;
      throw new Failure(409, `Stopped: ${kind} is in ${where} (commit ${commit}). Nothing was ${what}.`);
    }
  }
}
