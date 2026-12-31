// Manages skills per tool (Claude, Codex, OpenCode, Antigravity): lists what is on this computer,
// previews the full text from GitHub at a pinned commit, verifies SHA-256 sums, refuses unshown
// scripts, never overwrites existing skills, and removes only unchanged skills that Crew added.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { ALLOWED_LICENSES, BLOCKED_SKILLS, SKILLS_CATALOG, SKILL_LINKS } from './skills-catalog.mjs';

export const SKILL_TOOLS = [
  { id: 'claude', name: 'Claude', dir: '.claude', display: '~/.claude/skills' },
  { id: 'codex', name: 'Codex', dir: '.codex', display: '~/.codex/skills' },
  { id: 'opencode', name: 'OpenCode', dir: '.agents', display: '~/.agents/skills' },
  { id: 'antigravity', name: 'Antigravity', dir: '.gemini', display: '~/.gemini/skills' },
];

const TOOL_BY_ID = new Map(SKILL_TOOLS.map((t) => [t.id, t]));
const SAFE_SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SAFE_CATALOG_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAFE_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_COMMIT = /^[0-9a-f]{40}$/i;
const SCRIPT_EXT = /\.(sh|bash|zsh|fish|csh|ksh|py|js|mjs|cjs|ts|mts|cts|rb|pl|pm|php|ps1|psm1|bat|cmd|command|exe|app|dmg|pkg|scpt|applescript)$/i;
const MAX_FILE_BYTES = 1 << 20;
const MAX_SKILL_BYTES = 5 << 20;
const MAX_FILES = 50;

function lstat(p) {
  return fs.lstatSync(p, { throwIfNoEntry: false });
}

function realpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

const inside = (root, at) => at === root || at.startsWith(root + path.sep);

function safeRelPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || rel.includes('\\') || rel.startsWith('/') || rel.endsWith('/')) {
    return null;
  }
  const parts = rel.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..')) return null;
  return parts.join('/');
}

function isScript(relPath, buf) {
  const parts = relPath.split('/');
  if (SCRIPT_EXT.test(relPath) || parts.some((s) => s.toLowerCase() === 'scripts')) return true;
  return buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21; // #!
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readSummary(skillDir) {
  const file = path.join(skillDir, 'SKILL.md');
  const st = lstat(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return '';
  let text = '';
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const buf = Buffer.alloc(4096);
      text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, 4096, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const desc = /^description:\s*["']?(.+?)["']?\s*$/m.exec(head)?.[1];
  const line = text.replace(/^---\r?\n[\s\S]*?\r?\n---/, '').split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#'));
  return (desc || line || '').trim().replace(/\s+/g, ' ').slice(0, 140);
}

/** Walks a directory strictly without following symlinks; returns { rel: sha256 } or null if any link/error. */
function hashTree(dir) {
  const out = {};
  let count = 0;
  let total = 0;
  const walk = (at, rel, depth) => {
    if (depth > 8) return false;
    const entries = fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.name === '.' || e.name === '..') return false;
      const full = path.join(at, e.name);
      const st = lstat(full);
      if (!st || st.isSymbolicLink()) return false;
      const nextRel = rel ? `${rel}/${e.name}` : e.name;
      if (st.isDirectory()) {
        if (!walk(full, nextRel, depth + 1)) return false;
      } else if (st.isFile()) {
        count += 1;
        total += st.size;
        if (count > MAX_FILES || st.size > MAX_FILE_BYTES || total > MAX_SKILL_BYTES) return false;
        out[nextRel] = sha256Hex(fs.readFileSync(full));
      } else {
        return false;
      }
    }
    return true;
  };
  try {
    const st = lstat(dir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
    return walk(dir, '', 0) ? out : null;
  } catch {
    return null;
  }
}

function sameHashes(actual, expected) {
  if (!actual || !expected || typeof expected !== 'object') return false;
  const keysA = Object.keys(actual).sort();
  const keysE = Object.keys(expected).sort();
  if (keysA.length !== keysE.length) return false;
  return keysA.every((k, i) => k === keysE[i] && actual[k] === String(expected[k]).toLowerCase());
}

function assertToolDirsClean(home, tool) {
  const homeReal = realpath(home);
  if (!homeReal) throw new Failure(400, 'Home folder is not ready.');
  const toolRoot = path.join(home, tool.dir);
  const skillsDir = path.join(toolRoot, 'skills');
  for (const p of [toolRoot, skillsDir]) {
    const st = lstat(p);
    if (st) {
      if (st.isSymbolicLink()) throw new Failure(400, 'Crew will not use a linked skills folder.');
      if (!st.isDirectory()) throw new Failure(400, 'Skills folder path is not a folder.');
      const rp = realpath(p);
      if (!rp || !inside(homeReal, rp)) throw new Failure(400, 'Skills folder points outside your home folder.');
    }
  }
  return { homeReal, toolRoot, skillsDir };
}

function assertCatalogEntry(item) {
  if (!item || typeof item !== 'object') throw new Failure(404, 'That skill is not in Crew’s catalog.');
  if (BLOCKED_SKILLS.has(item.id) || BLOCKED_SKILLS.has(item.name)) {
    throw new Failure(403, 'Open this skill on GitHub instead.');
  }
  if (!ALLOWED_LICENSES.has(item.license)) {
    throw new Failure(403, 'Crew only adds skills with an MIT, Apache-2.0 or BSD licence.');
  }
  if (!SAFE_CATALOG_NAME.test(item.name || '') || item.name === '.' || item.name === '..') {
    throw new Failure(400, 'Invalid skill name.');
  }
  if (!SAFE_REPO.test(item.repository || '') || item.repository.split('/').some((s) => s === '.' || s === '..')) {
    throw new Failure(400, 'Invalid skill repository.');
  }
  if (!SAFE_COMMIT.test(item.commit || '')) {
    throw new Failure(400, 'Skill commit is not pinned.');
  }
  const basePath = safeRelPath(item.path);
  if (!basePath) throw new Failure(400, 'Invalid skill folder path.');
  if (!Array.isArray(item.files) || !item.files.length || item.files.length > MAX_FILES) {
    throw new Failure(400, 'Invalid skill file list.');
  }
  const seen = new Set();
  for (const f of item.files) {
    const rel = safeRelPath(f?.path);
    if (!rel || seen.has(rel)) throw new Failure(400, 'Invalid skill file path.');
    seen.add(rel);
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(f.sha256)) {
      throw new Failure(400, 'Invalid file checksum in catalog.');
    }
  }
  return basePath;
}

export function createSkills({ home, dir, catalog = SKILLS_CATALOG, links = SKILL_LINKS, rawBase = 'https://raw.githubusercontent.com', fetch: fetchFn = globalThis.fetch } = {}) {
  const manifestFile = path.join(dir, 'skills-installed.json');

  function loadManifest() {
    try {
      const raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      if (raw?.version === 1 && raw.installed && typeof raw.installed === 'object') return raw.installed;
    } catch {}
    return {};
  }

  function saveManifest(installed) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${manifestFile}.${crypto.randomUUID()}`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, installed }, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, manifestFile);
  }

  async function downloadVerified(item) {
    const basePath = assertCatalogEntry(item);
    const rootUrl = String(rawBase).replace(/\/+$/, '');
    let total = 0;
    const downloaded = [];
    for (const f of item.files) {
      const rel = safeRelPath(f.path);
      const url = `${rootUrl}/${item.repository}/${item.commit}/${basePath}/${rel}`;
      let res;
      try {
        res = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      } catch {
        throw new Failure(502, 'Could not download this skill from GitHub.');
      }
      if (!res?.ok) throw new Failure(502, 'Could not download this skill from GitHub.');
      const buf = Buffer.from(await res.arrayBuffer());
      total += buf.length;
      if (buf.length > MAX_FILE_BYTES || total > MAX_SKILL_BYTES) {
        throw new Failure(400, 'This skill is too big.');
      }
      if (buf.includes(0)) {
        throw new Failure(400, 'This skill includes a binary file that Crew cannot show as text.');
      }
      const actualSha = sha256Hex(buf);
      if (actualSha !== f.sha256.toLowerCase()) {
        throw new Failure(400, 'This skill did not match its saved checksum and was not added.');
      }
      downloaded.push({
        path: rel,
        sha256: actualSha,
        size: buf.length,
        script: isScript(rel, buf),
        buf,
        text: buf.toString('utf8'),
      });
    }
    return downloaded;
  }

  function list() {
    const installed = loadManifest();
    const installedBySkill = new Map();
    const crewBySkill = new Map();

    const tools = SKILL_TOOLS.map((tool) => {
      const skills = [];
      const skillsDir = path.join(home, tool.dir, 'skills');
      const rootSt = lstat(skillsDir);
      const homeReal = realpath(home);
      const rootReal = rootSt && !rootSt.isSymbolicLink() && rootSt.isDirectory() ? realpath(skillsDir) : null;
      if (rootReal && homeReal && inside(homeReal, rootReal)) {
        let entries = [];
        try {
          entries = fs.readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        } catch {}
        for (const e of entries) {
          if (e.name.startsWith('.') || !SAFE_SKILL_NAME.test(e.name)) continue;
          const skillDir = path.join(skillsDir, e.name);
          const st = lstat(skillDir);
          if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
          if (!lstat(path.join(skillDir, 'SKILL.md'))) continue;
          const key = `${tool.id}:${e.name}`;
          const rec = installed[key];
          const addedByCrew = Boolean(rec && rec.tool === tool.id && rec.name === e.name);
          const removable = addedByCrew ? sameHashes(hashTree(skillDir), rec.files) : false;
          if (!installedBySkill.has(e.name)) installedBySkill.set(e.name, []);
          installedBySkill.get(e.name).push(tool.id);
          if (addedByCrew) {
            if (!crewBySkill.has(e.name)) crewBySkill.set(e.name, []);
            crewBySkill.get(e.name).push(tool.id);
          }
          skills.push({
            id: e.name,
            name: e.name,
            summary: readSummary(skillDir),
            addedByCrew,
            removable,
            path: `${tool.display}/${e.name}`,
          });
        }
      }
      return {
        id: tool.id,
        name: tool.name,
        folder: tool.display,
        exists: Boolean(rootReal),
        skills,
      };
    });

    const catalogView = catalog
      .filter((item) => !BLOCKED_SKILLS.has(item.id) && ALLOWED_LICENSES.has(item.license))
      .map((item) => ({
        id: item.id,
        name: item.name,
        title: item.title,
        summary: item.summary,
        author: item.author,
        license: item.license,
        repository: item.repository,
        commit: item.commit,
        fileCount: item.files.length,
        installedTools: installedBySkill.get(item.name) || [],
        crewTools: crewBySkill.get(item.name) || [],
      }));

    return { tools, catalog: catalogView, links };
  }

  async function preview(id) {
    if (typeof id !== 'string' || !id) throw new Failure(400, 'Choose a skill first.');
    const item = catalog.find((c) => c.id === id);
    const downloaded = await downloadVerified(item);
    return {
      id: item.id,
      name: item.name,
      title: item.title,
      summary: item.summary,
      author: item.author,
      license: item.license,
      repository: item.repository,
      commit: item.commit,
      files: downloaded.map(({ path: p, sha256, size, script, text }) => ({ path: p, sha256, size, script, text })),
      destinations: SKILL_TOOLS.map((t) => ({
        id: t.id,
        name: t.name,
        folder: t.display,
        target: `${t.display}/${item.name}`,
        exists: Boolean(lstat(path.join(home, t.dir, 'skills', item.name))),
      })),
    };
  }

  async function add({ id, tools, shown }) {
    if (typeof id !== 'string' || !id) throw new Failure(400, 'Choose a skill first.');
    if (!Array.isArray(tools) || !tools.length) throw new Failure(400, 'Choose at least one tool.');
    const picked = [];
    for (const tid of tools) {
      if (typeof tid !== 'string' || !TOOL_BY_ID.has(tid)) throw new Failure(400, 'Unknown tool.');
      if (!picked.includes(tid)) picked.push(tid);
    }
    if (!Array.isArray(shown)) throw new Failure(400, 'Show the whole skill first before adding it.');

    const item = catalog.find((c) => c.id === id);
    const downloaded = await downloadVerified(item);

    const shownMap = new Map();
    for (const s of shown) {
      if (typeof s === 'string') {
        if (!shownMap.has(s)) shownMap.set(s, null);
      } else if (s && typeof s.path === 'string') {
        shownMap.set(s.path, typeof s.sha256 === 'string' ? s.sha256.toLowerCase() : null);
      }
    }
    for (const f of downloaded) {
      const has = shownMap.has(f.path);
      const shownHash = shownMap.get(f.path);
      if (!has || (shownHash !== null && shownHash !== f.sha256)) {
        throw new Failure(400, f.script ? 'Refused: this skill includes a script that was not shown.' : 'Show the whole text of this skill before adding it.');
      }
      if (f.script && shownHash === null) {
        throw new Failure(400, 'Refused: this skill includes a script that was not shown.');
      }
    }

    const targets = picked.map((tid) => {
      const tool = TOOL_BY_ID.get(tid);
      const { homeReal, toolRoot, skillsDir } = assertToolDirsClean(home, tool);
      const destDir = path.join(skillsDir, item.name);
      if (lstat(destDir)) {
        throw new Failure(409, `${tool.name} already has a skill called ${item.name}. Crew never overwrites an existing skill.`);
      }
      const resolvedDest = path.resolve(destDir);
      if (!inside(path.resolve(skillsDir), resolvedDest)) {
        throw new Failure(400, 'Invalid skill path.');
      }
      for (const f of downloaded) {
        const outFile = path.resolve(destDir, f.path);
        if (!inside(resolvedDest, outFile)) throw new Failure(400, 'Invalid skill file path.');
      }
      return { tool, homeReal, toolRoot, skillsDir, destDir };
    });

    const created = [];
    try {
      for (const t of targets) {
        if (!lstat(t.toolRoot)) fs.mkdirSync(t.toolRoot, { mode: 0o700 });
        if (!lstat(t.skillsDir)) fs.mkdirSync(t.skillsDir, { mode: 0o700 });
        assertToolDirsClean(home, t.tool);
        fs.mkdirSync(t.destDir, { mode: 0o700 });
        created.push(t.destDir);
        const realDest = realpath(t.destDir);
        if (!realDest || !inside(t.homeReal, realDest)) throw new Failure(400, 'Invalid destination folder.');
        for (const f of downloaded) {
          const parts = f.path.split('/');
          let cur = t.destDir;
          for (let i = 0; i < parts.length - 1; i++) {
            cur = path.join(cur, parts[i]);
            const st = lstat(cur);
            if (st) {
              if (st.isSymbolicLink() || !st.isDirectory()) throw new Failure(400, 'Crew will not write through a link.');
            } else {
              fs.mkdirSync(cur, { mode: 0o700 });
            }
          }
          fs.writeFileSync(path.join(t.destDir, f.path), f.buf, { mode: 0o600, flag: 'wx' });
        }
      }
    } catch (e) {
      for (const d of created) fs.rmSync(d, { recursive: true, force: true });
      if (e instanceof Failure) throw e;
      if (e?.code === 'EEXIST') throw new Failure(409, 'That skill already exists. Crew never overwrites an existing skill.');
      throw new Failure(500, 'Could not save that skill.');
    }

    const filesMap = Object.fromEntries(downloaded.map((f) => [f.path, f.sha256]));
    const manifest = loadManifest();
    for (const t of targets) {
      manifest[`${t.tool.id}:${item.name}`] = {
        id: item.id,
        name: item.name,
        tool: t.tool.id,
        repository: item.repository,
        commit: item.commit,
        license: item.license,
        installedAt: Date.now(),
        files: filesMap,
      };
    }
    saveManifest(manifest);
    return list();
  }

  function remove({ id, tool }) {
    if (typeof tool !== 'string' || !TOOL_BY_ID.has(tool)) throw new Failure(400, 'Unknown tool.');
    if (typeof id !== 'string' || !SAFE_SKILL_NAME.test(id) || id === '.' || id === '..') {
      throw new Failure(400, 'Invalid skill name.');
    }
    const t = TOOL_BY_ID.get(tool);
    const manifest = loadManifest();
    const key = `${t.id}:${id}`;
    const rec = manifest[key];
    if (!rec || rec.tool !== t.id || rec.name !== id) {
      throw new Failure(403, 'Crew only removes skills that Crew added.');
    }
    const { homeReal, skillsDir } = assertToolDirsClean(home, t);
    const destDir = path.join(skillsDir, id);
    const destSt = lstat(destDir);
    if (!destSt || destSt.isSymbolicLink() || !destSt.isDirectory()) {
      throw new Failure(409, 'This skill was changed after Crew added it, so Crew left it alone.');
    }
    const realDest = realpath(destDir);
    if (!realDest || !inside(homeReal, realDest)) {
      throw new Failure(400, 'Crew will not remove a linked folder.');
    }
    if (!sameHashes(hashTree(destDir), rec.files)) {
      throw new Failure(409, 'This skill was changed after Crew added it, so Crew left it alone.');
    }
    fs.rmSync(destDir, { recursive: true, force: false });
    delete manifest[key];
    saveManifest(manifest);
    return list();
  }

  return { list, preview, add, remove };
}
