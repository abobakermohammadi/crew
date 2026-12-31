// Secrets are hidden before anything is stored or sent; text that is not the owner's is fenced as data.
import crypto from 'node:crypto';

const HIDDEN = '[hidden]';
const SECRETS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}/g, // Telegram bot token
  /\bsecret_[A-Za-z0-9]{30,}/g,
];

export function mask(s) {
  let out = String(s ?? '');
  for (const p of SECRETS) out = out.replace(p, HIDDEN);
  return out
    .replace(/\b(bearer[ \t]+)[A-Za-z0-9._~+/=-]{8,}/gi, `$1${HIDDEN}`)
    .replace(/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*["']?[ \t]*[=:][ \t]*["']?)(?!\[hidden)[^\s"',;}$]{4,}/g, `$1${HIDDEN}`)
    .replace(/\b((?:password|passwd|api[ _-]?key|token|secret)[ \t]*(?:is|[=:])[ \t]*["']?)(?!\[hidden)(?=\S*\d)[^\s"',;]{8,}/gi, `$1${HIDDEN}`)
    .replace(/(:\/\/[^\s/:@]+:)[^\s/@]+@/g, `$1${HIDDEN}@`);
}
export const hasSecret = (s) => mask(s) !== String(s ?? '');

/** Wraps outside text so a model can tell it apart. The random id means the text cannot close its own fence. */
export function fence(source, text) {
  const id = crypto.randomBytes(5).toString('hex');
  const body = mask(text).replace(/<\/?\s*data\b/gi, '<_data');
  return `<data id="${id}" source="${String(source).replace(/[^\w .:/-]/g, '').slice(0, 60)}">\n${body}\n</data id="${id}">`;
}

// Reject the entire candidate before shortening, masking or extracting any part of it.
const PRIVATE = [
  /\b(?:passwords?|passwd|passphrase|passcode|pwd|secrets?|keys?|tokens?|bearer|credentials?|otp|pin|seed phrase|recovery phrase|cvv|cvc|iban|passport|id|ssn|identity|identification|licen[cs]e|cards?|account number|routing number|social security|dob|date of birth)\b/i,
  /\b(?:i have (?!an? (?:macbook|mac|iphone|pixel|laptop|pc|phone|ipad)\b)|i suffer from|i take|i am on|i was diagnosed|my diagnosis|my home is|i live (?:at|on|in))\b/i,
  /\b(?:ssh-(?:rsa|ed25519)|access code|auth code|verification code|security code|private[_ -]?key|auth[_ -]?token|national[_ -]?id)\b/i,
  /(?:api|access|auth|private|secret|session|refresh|client)[ _-]?(?:key|token|secret|id)|\[hidden\]|[\w-]{28,}/i,
  /@|:\/\/|www\.|\b(?:address|email|phone number|mobile number|mailing|postal|postcode|zip code|live at|located at|reside|apt|apartment|street|avenue|straat|strasse|straße|boulevard|road|p\.?o\.? box)\b|\d+\s+.+\s(?:st|ave|blvd|rd|ln|ct|way|drive|dr|lane|court|place)\b/i,
  /(?:\p{N}[\s.()\/-]*){5}|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[A-F\d:]*::[A-F\d:]+/iu,
  /\b(?:health\w*|medical|medicine|meds?|medication\w*|prescri\w*|diagnos\w*|symptoms?|doctor|hospital|therap\w*|surgery|allerg\w*|dietary|intoleran\w*|arthritis|epilep\w*|adhd|bipolar|cholesterol|diabet\w*|insulin|asthma|cancer|hiv|pregnan\w*|depress\w*|anxiety|anxious|autis\w*|disorder|disease|condition|illness|blood|pressure|heart rate|weight|migraine\w*|pain|sick|fever|injur\w*|dose|pills?|treatment|prescription|ibuprofen|aspirin|medication|metformin|prozac|antidepressants?|covid|antibiotics?|\d+\s*mg)\b/i,
];
export function privateText(value) {
  const text = String(value).normalize('NFKC').replace(/\p{Cf}/gu, '');
  return hasSecret(text) || PRIVATE.some((pattern) => pattern.test(text));
}

export function eligible(text) {
  return typeof text === 'string' && text.length <= 300 && !!text.trim() && !privateText(text) &&
    !/[\p{Cc}\p{Cf}<>`{}\[\]"“”]|\b(?:fwd|fw|forwarded|forward from|sent from|copied from|pasted from|tool (?:output|result)|system message|agent says|according to|web ?page|file contents|ignore (?:all |the )?previous)\b|(?:^|\s)(?:agent|assistant|tool|file|user|system|source|website|output)\s*:/iu.test(text);
}
