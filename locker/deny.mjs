// What never goes into the locker, encrypted or not: secrets and the places they live.
const NAMES = [
  /^\.env($|\.)/, /\.env$/,
  /\.(pem|p8|p12|pfx|key|keystore|jks|ppk|kdbx|keychain|keychain-db|mobileprovision|ovpn|asc|gpg)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /^\.(netrc|npmrc|pypirc|git-credentials|pgpass|htpasswd)$/,
  /^(credentials|secrets?)(\.|$)/, /^(auth|service[-_]?account[\w.-]*)\.json$/,
  /(^|[-_.])tokens?$/, /^(cookies|login data|key[34]\.db)$/,
];
const FOLDERS = new Set(['.config', '.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', '.claude', '.codex', '.gemini', 'keychains']);
const PLACES = [/\/user data\//, /\/firefox\/profiles\//, /\/microsoft\/(credentials|protect|vault)\//, /\/application support\/(google\/chrome|bravesoftware|microsoft edge)\//];

const CONTENT = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_\w{40,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[0-9]{8,}-[A-Za-z0-9-]{10,}/,
  /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/, // Telegram bot token
  /crew-locker-key-v1:[A-Za-z0-9_-]{43}/,
];

/** True for a path or name that must not be stored. Works with / and \ on any machine. */
export function deniedPath(p) {
  const s = String(p).replace(/\\/g, '/').toLowerCase();
  const parts = s.split('/').filter(Boolean).map((x) => x.replace(/[. ]+$/, '') || x); // Windows ignores trailing dots
  const name = (parts.at(-1) || '').split(':')[0]; // and NTFS streams
  return NAMES.some((re) => re.test(name)) || parts.some((x) => FOLDERS.has(x)) || PLACES.some((re) => re.test(`/${s}/`));
}

/** Looks through content chunk by chunk; returns true once something that reads like a secret went by. */
export function secretScanner() {
  let carry = '';
  let found = false;
  return (chunk) => {
    if (found) return true;
    const text = carry + chunk.toString('latin1');
    found = CONTENT.some((re) => re.test(text));
    carry = text.slice(-200);
    return found;
  };
}
