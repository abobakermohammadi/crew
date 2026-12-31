// The owner's skills, copied into an account folder. Only real files under the skill folders the owner
// trusts; no link is followed out of them; no hooks or settings; nothing gains a right to run.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const NOTE = '.crew-skills.json';
const FILE = 1 << 20;
const SKILL = 5 << 20;
const ALL = 50 << 20;
const FILES = 3000;
const SKIP = /^(\.git|node_modules|__pycache__|\.DS_Store|hooks|hooks\.json|\.claude-plugin|plugin\.json|settings(\.local)?\.json|\.mcp\.json|\.env.*|credentials.*|.*\.(pem|key|p12))$/i;

const inside = (root, at) => at === root || at.startsWith(root + path.sep);
const realpath = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/** {files: [{rel, from, size, mtime}]} of one skill, or {why} when it has to stay. */
function look(dir, trusted) {
  const files = [];
  let total = 0;
  const walk = (at, rel, depth) => {
    for (const name of fs.readdirSync(at)) {
      if (SKIP.test(name)) continue;
      const here = realpath(path.join(at, name));
      if (!here || !trusted.some((r) => inside(r, here))) throw new Error('a link leads elsewhere');
      const st = fs.statSync(here);
      if (st.isDirectory()) {
        if (depth >= 5) throw new Error('too deep');
        walk(here, path.join(rel, name), depth + 1);
      } else if (st.isFile()) {
        total += st.size;
        if (st.size > FILE || total > SKILL || files.length >= 300) throw new Error('too big');
        files.push({ rel: path.join(rel, name), from: here, size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  try {
    walk(dir, '', 0);
    const main = files.find((f) => f.rel === 'SKILL.md');
    if (main && /^---\r?\n(?:(?!---)[^\n]*\n)*?hooks\s*:/.test(fs.readFileSync(main.from, 'utf8'))) return { why: 'has hooks' };
    return { files, total };
  } catch (e) {
    return { why: e.message };
  }
}

/** From `<toolHome>/skills` into `<account>/skills`. Only what Crew put there is ever replaced. */
export function copySkills(userHome, toolHome, account) {
  const source = path.join(toolHome, 'skills');
  const target = path.join(account, 'skills');
  const note = path.join(account, NOTE);
  const trusted = ['.codex', '.claude', '.agents'].map((d) => realpath(path.join(userHome, d, 'skills'))).filter(Boolean);
  let had = { sig: '', copied: [] };
  try {
    had = JSON.parse(fs.readFileSync(note, 'utf8'));
  } catch {}

  const found = [];
  const left = [];
  let total = 0;
  let count = 0;
  const root = realpath(source);
  for (const name of root && trusted.includes(root) ? fs.readdirSync(root).sort() : []) {
    if (name.startsWith('.')) continue;
    const dir = realpath(path.join(root, name));
    if (!dir || !trusted.some((r) => inside(r, dir))) {
      left.push(name);
      continue;
    }
    if (!fs.statSync(dir).isDirectory()) continue;
    const skill = look(dir, trusted);
    if (skill.why || total + skill.total > ALL || count + skill.files.length > FILES) left.push(name);
    else {
      total += skill.total;
      count += skill.files.length;
      found.push({ name, files: skill.files });
    }
  }
  // A skills folder that is itself a link out of the trusted ones is not read at all.
  if (fs.existsSync(source) && !(root && trusted.includes(root))) left.push('skills folder');

  const sig = crypto.createHash('sha256').update(JSON.stringify([left, found])).digest('base64url');
  if (sig === had.sig) return;
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(target);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  // Names come from our own note, but a tampered one must not reach outside.
  for (const name of had.copied) if (path.basename(name) === name && !name.startsWith('.')) fs.rmSync(path.join(target, name), { recursive: true, force: true });
  const copied = [];
  for (const { name, files } of found) {
    const to = path.join(target, name);
    if (fs.lstatSync(to, { throwIfNoEntry: false })) continue; // the account's own
    copied.push(name);
    for (const f of files) {
      fs.mkdirSync(path.join(to, path.dirname(f.rel)), { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(to, f.rel), fs.readFileSync(f.from), { mode: 0o600, flag: 'wx' });
    }
  }
  fs.rmSync(note, { force: true });
  fs.writeFileSync(note, JSON.stringify({ sig, copied, left }), { mode: 0o600, flag: 'wx' });
}

/** For the app: which skills could not come along. */
export function skillsNote(account) {
  try {
    const { left } = JSON.parse(fs.readFileSync(path.join(account, NOTE), 'utf8'));
    return left?.length ? { skillsLeft: left.slice(0, 30) } : {};
  } catch {
    return {};
  }
}
