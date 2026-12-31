// Alfred's markdown as the few tags Telegram takes. A name or an answer can never put its own markup in.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function balanced(html) {
  const open = [];
  for (const m of html.matchAll(/<(\/?)(b|i|code|a)(?:\s[^>]*)?>/g)) {
    if (!m[1]) open.push(m[2]);
    else if (open.pop() !== m[2]) return false;
  }
  return !open.length;
}
function inline(line) {
  // Code first, so stars inside it stay stars.
  return esc(line).split(/(`[^`\n]+`)/).map((part) => /^`[^`]+`$/.test(part) ? `<code>${part.slice(1, -1)}</code>` : part
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s"]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>')).join('');
}
export function html(md) {
  const out = String(md ?? '').replace(/\r\n/g, '\n').replace(/^```.*$/gm, '').split('\n').map((raw) => {
    const s = raw.trimEnd(), h = /^#{1,6}\s+(.*)$/.exec(s), b = /^\s*[-*•]\s+(.*)$/.exec(s);
    return h ? `<b>${esc(h[1].replace(/[*`]/g, ''))}</b>` : b ? '• ' + inline(b[1]) : inline(s);
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return balanced(out) ? out : esc(String(md)).trim();
}
/** Parts of at most `max` letters, cut at a paragraph, a line, a sentence or a space. No word is lost. */
export function parts(text, max = 3500) {
  const out = [];
  let rest = String(text ?? '').trim();
  while (rest.length > max) {
    const head = rest.slice(0, max);
    const at = [head.lastIndexOf('\n\n'), head.lastIndexOf('\n'), head.lastIndexOf('. ') + 1, head.lastIndexOf(' ')].find((i) => i > max * 0.4) || max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return rest ? [...out, rest] : out;
}
