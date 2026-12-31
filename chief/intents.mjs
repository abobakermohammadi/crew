// What can be done with no AI at all. Plain code, run only on the owner's own typed words.
import { parseOrder } from './sessions.mjs';

const RULES = [
  ['status', /^(what'?s|what is) (running|happening|going on)\??$|^(status|agents)\??$|^who('s| is) working\??$/i],
  ['brief', /^(brief( me)?|catch me up|what did i miss|while i was (gone|away))\??$/i],
  ['limits', /^(limits?|usage|budget|meter)\??$|^how much (have i|did (i|we)) (used?|spent?)\??$|^(how much( \w+)?( is| do i have| have i got)?) left\??$|^how much \w+( usage)? do i have( left)?\??$/i],
  ['feed', /^(feed|show (me )?(the )?feed|anything cool\??)$/i],
  ['help', /^(help|\/help|\/start|what can you do\??)$/i],
  ['open', /^(open (work|tasks)|what('?s| is) (open|left)( to do)?)\??$/i],
  ['jobs', /^jobs\??$/i],
  ['file', /^(?:please )?(?:send|share) me (?:the )?(?:file )?(.+?)(?: here| please| on telegram)*[.!?]?$/i],
  ['queue', /^(?:queue|job|later|for later)\s*:\s*([\s\S]+)$/i],
  ['recall', /^what did (?:we|i) decide (?:about|on|for) (.+?)\??$/i],
  ['review', /^(review (today|the day)|learn from today)$/i],
  ['less', /^(less of (this|that)|stop telling me (this|that))\b.*$/i],
  ['undo', /^(undo( that)?|take that back)\.?$/i],
  ['forget', /^forget (?:that|this|it|(?:about )?(.+?))\.?$/i],
  ['remember', /^(?:remember|note)(?: that|:)?\s+([\s\S]+)$/i],
  ['remind', /^remind me (?:(?:in (\d+)\s*(min|mins|minutes?|h|hours?))|(?:at (\d{1,2})(?::(\d\d))?\s*(am|pm)?))\s*(?:to|that|:)?\s+([\s\S]+)$/i],
  ['wake', /^wake me (?:up )?(?:for|if) (?:approvals? (?:from|on|in) )?(.+?)(?: needs (?:me|approval))?\.?$/i],
  // A correction, in his words: saved at once.
  ['correct', /^(?!never ?mind)(?:(?:no|nah|nope)[,.!]?\s+)?(?:never|always|don'?t ever|do not ever|from now on)\b[\s\S]{3,}$|^(?:no|nah|nope)[,.!]\s+(?:don'?t|do not|stop|not like that|i (?:want|prefer|like))[\s\S]*$/i],
];

export function intentOf(message) {
  const text = message.trim();
  for (const [name, pattern] of RULES) {
    const m = pattern.exec(text);
    if (m) return { name, m };
  }
  const order = parseOrder(text);
  if (order) return { name: 'order', order };
  return { name: 'talk' };
}

/** Thinking that is worth the big model. */
export const wantsBig = (text) => /\bthink (hard|deep|big)|\bbrainstorm|\bbusiness (idea|plan)|\bstrategy\b|\bplan (for|out)\b|\bshould i\b|\bpricing\b/i.test(text);

export function remindAt(m, now) {
  if (m[1]) return now + Number(m[1]) * (m[2].startsWith('h') ? 3600_000 : 60_000);
  const at = new Date(now);
  const hour = m[5] ? (Number(m[3]) % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0) : Number(m[3]);
  if (hour > 23 || Number(m[4] || 0) > 59) return null;
  at.setHours(hour, Number(m[4] || 0), 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}
