// Small helpers for untrusted text on its way to a client.
export const cut = (s, n) => {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
export const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** Home folder paths become "~", so account names stay on the Mac. Also catches names that were cut off midway. */
export const tidier = (home) => (s) => {
  s = mask(s);
  if (home && home.length > 1) s = s.split(home).join('~');
  return s.replace(/\/Users\/[^/\s"'`…]*/g, '~');
};
export const baseName = (p) => String(p ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';

// Terminal colour codes and other control characters mean nothing on a watch.
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-_])/g;
export const plain = (s) =>
  String(s ?? '')
    .replace(ANSI, '')
    .replace(/\r\n/g, '\n')
    .replace(/[^\n]*\r/g, '') // a redrawn progress line keeps only its last state
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

const HIDDEN = '[hidden]';
const SECRETS = [
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
];
/** Hides obvious secrets. Line breaks are kept, so line counts stay true. Best effort, not a guarantee. */
export const mask = (s) => {
  let out = String(s ?? '').replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    (block) => block.split('\n').map(() => HIDDEN).join('\n'));
  for (const pattern of SECRETS) out = out.replace(pattern, HIDDEN);
  return out
    .replace(/\b(bearer[ \t]+)[A-Za-z0-9._~+/=-]{8,}/gi, `$1${HIDDEN}`)
    // ENV_STYLE names: whatever follows. Other spellings only when it is a quoted literal.
    .replace(/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*["']?[ \t]*[=:][ \t]*["']?)(?!\[hidden)[^\s"',;}$]{4,}/g, `$1${HIDDEN}`)
    .replace(/\b(\w*(?:key|token|secret|password|passwd)\w*["']?[ \t]*[=:][ \t]*["'])(?!\[hidden)[^\s"']{8,}(?=["'])/gi, `$1${HIDDEN}`)
    .replace(/(:\/\/[^\s/:@]+:)[^\s/@]+@/g, `$1${HIDDEN}@`);
};

/** The first lines, with a count of the rest. */
export const clip = (s, lines = 20, chars = 1500) => {
  const all = String(s ?? '').replace(/\s+$/, '').split('\n');
  const out = [];
  let size = 0;
  for (const line of all) {
    if (out.length >= lines || size >= chars) break;
    out.push(cut(line, chars - size));
    size += line.length + 1;
  }
  const rest = all.length - out.length;
  return out.join('\n') + (rest ? `\n… +${rest} line${rest === 1 ? '' : 's'}` : '');
};

// What Crew itself adds to a task (projects/machine.mjs and engine.mjs): the person never wrote it.
// The second form is for titles, which may be cut off in the middle of the note.
const NOTE = /[ \t]*\n*\(You are in your own git worktree on branch [^\n]*?Commit here only; do not push, merge or switch branches\.\)/g;
const CUT_NOTE = /\s*\(You are in(?: your(?: own(?: git(?: worktree\b[\s\S]*)?)?)?)?\s*…?$|\s*\(You are in your own git worktree on branch[\s\S]*$/;
export const unnote = (s) => String(s ?? '').replace(NOTE, '');
export const unnoteTitle = (s) => unnote(s).replace(CUT_NOTE, '').trimEnd();

/** Markdown marks off, for one line on a small screen. Links keep their words; emoji stay. */
export function bare(s) {
  return oneLine(String(s ?? '')
    .replace(/```[\w-]*/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)?/g, '$1')
    .replace(/(^|\n)\s*(?:#{1,6}|>+|[-*+]|\d{1,2}[.)])\s+/g, '$1')
    .replace(/(^|\s)#{1,6}(?=\s)/g, '$1')
    .replace(/(?<=[.!?:])\s+[-*+]\s+/g, ' ') // list signs left mid-line once lines were joined
    .replace(/\*\*|__(?=\S)|(?<=\S)__|~~|`/g, '')
    .replace(/(^|[\s("'])[*_](?=\S)([^*_\n]*?\S)[*_](?=$|[\s)"'.,:;!?…])/g, '$1$2'))
    .replace(/^(?:(?:>+|[-*+])\s+)+/, '');
}

/** The first sentence that says something ("Done." alone does not, if more follows). */
export function headline(s) {
  const sentences = bare(s).split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"'(\p{Extended_Pictographic}])/u);
  return sentences.find((x) => x.split(' ').length >= 3) ?? sentences[0] ?? '';
}

const CUT_PATH = /(?:^|\s)(?:~|\.{0,2})\/\S*…$|^(?:~|\.{0,2})\/\S+$/;
/** A title that is little more than a cut-off path says nothing: use what the agent last said. */
export function usefulTitle(title, doing) {
  const t = headline(title);
  if (!CUT_PATH.test(t)) return t;
  const said = headline(doing).split(' ').slice(0, 8).join(' ');
  return said && !CUT_PATH.test(said) ? said : t.replace(/\s*(?:~|\.{0,2})\/\S*$/, '') || 'Session';
}
