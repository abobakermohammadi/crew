// Which file the owner meant by "send me ...", and whether it may leave the Mac. Only a file inside a listed
// project, or a picture Crew itself keeps; never anything that looks like a secret.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasSecret } from './safety.mjs';

export const MAX_SEND = 20 * 1024 * 1024;
const PHOTO = /\.(png|jpe?g|webp)$/i;
const SECRET = /(^\.|\.(pem|key|p8|p12|pfx|keychain.*|mobileprovision)$|^id_(rsa|ed25519|ecdsa)|credentials|secret|passw|token)/i;
// Nothing can be read in these, so nothing can be checked.
const CLOSED = /\.(zip|tar|t?gz|bz2|xz|7z|rar|dmg|iso|sqlite3?|db|jar|ipa|apk)$/i;
const LAST = /^(?:my )?(?:last|latest|newest) (?:picture|pic|photo|screenshot|image)$/i;

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const inside = (root, file) => file.startsWith(root + path.sep);
/** "that" in "send me the plan" is not a file; a path, a name with an ending, or "the last picture" is. */
export const meansFile = (want) => LAST.test(want) || /^[~/]/.test(want) || /\.[a-z0-9]{1,8}$/i.test(want);

/** Pictures the owner attached in Crew, newest first. */
function pictures(crewDir) {
  const root = path.join(crewDir, 'attachments');
  const out = [];
  try {
    for (const folder of fs.readdirSync(root, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      for (const name of fs.readdirSync(path.join(root, folder.name))) {
        const file = path.join(root, folder.name, name);
        if (PHOTO.test(name)) out.push({ file, at: fs.statSync(file).mtimeMs });
      }
    }
  } catch {}
  return out.sort((a, b) => b.at - a.at).map((p) => p.file);
}

function allowed(file, roots) {
  const at = real(file);
  if (!at) return { why: 'I do not find that file.' };
  const root = roots.find((r) => inside(r, at));
  if (!root) return { why: 'I only send files from your projects, or pictures you gave Crew.' };
  if (at.slice(root.length + 1).split(path.sep).some((part) => SECRET.test(part))) return { why: 'That looks like a secret or a hidden file, so it stays on the Mac.' };
  const st = fs.statSync(at);
  if (!st.isFile() || st.nlink !== 1) return { why: 'That is not a plain file.' };
  if (st.size > MAX_SEND) return { why: 'That file is over 20 MB, so I did not send it.' };
  if (CLOSED.test(at)) return { why: 'I cannot look inside that kind of file, so I do not send it.' };
  if (!PHOTO.test(at) && hasSecret(fs.readFileSync(at, 'utf8'))) return { why: 'There seems to be a password or key in that file, so it stays on the Mac.' };
  return { file: at, name: path.basename(at), photo: PHOTO.test(at) && st.size <= 10 * 1024 * 1024 };
}

/** -> {file, name, photo} or {why}. `folders`: the listed projects. */
export function findFile(want, { folders = [], crewDir, home = os.homedir() }) {
  const projects = folders.map(real).filter((f) => f && f !== real(home) && f !== path.parse(f).root);
  const own = crewDir ? real(path.join(crewDir, 'attachments')) : null;
  const roots = own ? [...projects, own] : projects;
  if (LAST.test(want)) {
    const newest = crewDir && pictures(crewDir)[0];
    return newest ? allowed(newest, roots) : { why: 'Crew has no picture yet.' };
  }
  const name = want.replace(/^~(?=\/)/, home);
  if (path.isAbsolute(name)) return allowed(name, roots);
  const [first, ...rest] = name.split('/');
  const named = projects.filter((p) => path.basename(p).toLowerCase() === first.toLowerCase());
  const tries = named.length && rest.length ? named.map((p) => path.join(p, ...rest)) : projects.map((p) => path.join(p, name));
  const found = tries.filter((f) => fs.existsSync(f));
  if (found.length > 1) return { why: 'More than one project has that file. Say it as project/file.' };
  return found.length ? allowed(found[0], roots) : { why: 'I do not find that file in your projects.' };
}
