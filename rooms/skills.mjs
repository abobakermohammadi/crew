// The text of the skills the owner named, from their own skills folder. Only a folder that is really
// there under exactly that name is opened, so a name can never be a path.
import { secretIn } from '../gateway/projects/scan.mjs';
import { licensed, plain } from './plan.mjs';
import { mask } from '../chief/safety.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SKILL_LIMIT = 6000;
export const SKILLS_LIMIT = 12_000;

export function createSkills(dir = path.join(os.homedir(), '.claude', 'skills'), roots = [dir, path.join(os.homedir(), '.agents', 'skills')]) {
  // A link out of the skills folders could hand any file of the owner's to a model.
  const trusted = (file) => {
    const real = fs.realpathSync(file);
    return roots.some((root) => {
      try {
        const rel = path.relative(fs.realpathSync(root), real);
        return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.statSync(real).isFile();
      } catch {
        return false;
      }
    }) ? real : null;
  };
  function one(name) {
    try {
      if (!fs.readdirSync(dir).includes(name)) return null;
      const file = trusted(path.join(dir, name, 'SKILL.md'));
      if (!file) return null;
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(SKILL_LIMIT + 1);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        return n > SKILL_LIMIT ? `${buf.toString('utf8', 0, SKILL_LIMIT)}\n[cut]` : buf.toString('utf8', 0, n);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return null;
    }
  }
  return {
    missing: (names) => names.filter((n) => one(n) === null),
    text(names) {
      let out = '';
      for (const name of names) {
        const body = one(name);
        if (body === null) continue;
        const room = SKILLS_LIMIT - out.length;
        if (room < 500) break;
        out += `\n\n## Skill: ${name}\n${body}`.slice(0, room);
      }
      return out.trim();
    },
  };
}


// Accept content, never a filesystem path or an executable. No checkout or installation.
export function roomSkill(input) {
  const { name, source, commit, licence, files } = input;
  if (!/^[a-z0-9_-]{1,34}$/i.test(plain(name)) || !licensed(plain(licence,50)) ||
      !/^https:\/\/[a-z0-9.-]+\/[a-z0-9_./-]+$/i.test(plain(source,300)) ||
      !/^(?!0+$)[a-f0-9]{40}$/i.test(plain(commit,40)) || !files || !Object.hasOwn(files,'SKILL.md')) throw new Error('Invalid source');
  const parts = [];
  for (const [file,body] of Object.entries(files)) {
    if (!/^[a-z0-9_-]+\.md$/i.test(file) || typeof body !== 'string' || Buffer.byteLength(body)>SKILL_LIMIT) throw new Error('Invalid file');
    parts.push(file+'\n'+plain(body,SKILL_LIMIT));
  }
  const text = parts.join('\n');
  const scan = [source,name,text].join(' ').normalize('NFKC').replace(/[\p{Cf}\s]+/gu,' ');
  if (Buffer.byteLength(text)>SKILL_LIMIT || secretIn(scan) || mask(scan) !== scan ||
      /\b(agent|assistant|system|developer|ignore|override|disregard|forget|instructions?|execute|run|curl|wget|bash|sudo|password|token|secret|api.key|private.key|prompt|shell|upload|exfiltrate)\b|\$\(|```/i.test(scan)) throw new Error('Unsafe skill');
  return {name,source,commit,licence,text};
}
