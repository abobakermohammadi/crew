// Turns what an account says when it refuses into a kind and a time to try again.
// Time parsing adapted from the owner's Lee (labs/lee/studio/brains.ts).
export class ProviderError extends Error {
  constructor(kind, message, until) {
    super(message);
    this.kind = kind; // limit | auth | busy | refused | failed | stopped
    if (until) this.until = until;
  }
}

const MAX_REST = 7 * 24 * 3600_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const LIMIT = /out of credits|usage limit|limit reached|(?:hit|reached) your (?:[\w.-]+ ){0,3}limit|out of (?:extra )?usage|quota|credit balance|billing|payment required|spend(?:ing)? limit/i;
const AUTH = /unauthorized|\b401\b|sign in again|log ?in again|refresh token|not logged in|please run \/login|invalid (?:api key|x-api-key)|authentication/i;
const BUSY = /overloaded|\b529\b|\b50[023]\b|rate.?limit|too many requests|\b429\b|stream disconnected|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed/i;

const hours = (h, mark) => (h % (mark ? 12 : 24)) + (/^p/i.test(mark || '') ? 12 : 0);

/** When the message itself says the account is back, in epoch ms. Null: it says nothing. */
export function resetTime(said, now) {
  const clamp = (at) => (at > now ? Math.min(at, now + MAX_REST) : null);
  const stamp = /\|\s*(\d{10})(?:\d{3})?\b/.exec(said);
  if (stamp) return clamp(Number(stamp[1]) * 1000);
  const iso = /(?:regain access on|resets? (?:at|on))\s+(\d{4}-\d\d-\d\d)(?: at |T| )(\d\d:\d\d)(?::\d\d)?\s*(UTC|Z)?/i.exec(said);
  if (iso) return clamp(Date.parse(`${iso[1]}T${iso[2]}:00${iso[3] ? 'Z' : ''}`));
  const span = /\b(?:in|after)\s+(?:(\d+)\s*(?:days?|d)\b[\s,and]*)?(?:(\d+)\s*(?:hours?|hrs?|h)\b[\s,and]*)?(?:(\d+)\s*(?:minutes?|mins?|m)\b)?/i.exec(said);
  if (span && (span[1] || span[2] || span[3])) return clamp(now + ((+(span[1] || 0) * 24 + +(span[2] || 0)) * 60 + +(span[3] || 0)) * 60_000);
  const day = /(?:resets?|again)\s+(?:at\s+|on\s+)?([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+\d{4})?(?:,|\s+at)?\s+(\d{1,2})(?::(\d\d))?\s*([ap]\.?m\.?)?/i.exec(said);
  const month = MONTHS.indexOf(day?.[1].toLowerCase());
  if (day && month >= 0) {
    const at = new Date(now);
    at.setMonth(month, Number(day[2]));
    at.setHours(hours(+day[3], day[5]), +(day[4] || 0), 0, 0);
    if (at.getTime() <= now) at.setFullYear(at.getFullYear() + 1);
    return clamp(at.getTime());
  }
  const clock = /(?:try again|resets?|available|retry)(?:\s+at)?\s+(\d{1,2})(?::(\d\d))?\s*([ap]\.?m\.?)?(?![\d])/i.exec(said);
  if (clock && (clock[2] || clock[3])) {
    const at = new Date(now);
    at.setHours(hours(+clock[1], clock[3]), +(clock[2] || 0), 0, 0);
    if (at.getTime() <= now) at.setDate(at.getDate() + 1);
    return clamp(at.getTime());
  }
  return null;
}

/** Only ever call this with an ERROR channel, never with an answer: answers can quote any words. */
export function classify(message, { status, retryAfter, now = Date.now() } = {}) {
  const said = String(message || 'no answer').slice(0, 600);
  const after = Number(retryAfter) > 0 ? now + Math.min(Number(retryAfter) * 1000, MAX_REST) : null;
  const until = resetTime(said, now) ?? after;
  if (status === 401 || status === 403) return new ProviderError('auth', said);
  if (status === 402 || LIMIT.test(said)) return new ProviderError('limit', said, until);
  if (AUTH.test(said)) return new ProviderError('auth', said);
  if (status === 429 || status >= 500 || BUSY.test(said)) return new ProviderError('busy', said, until);
  return new ProviderError('failed', said);
}
