// "Share to my GitHub": a private repository on the owner's own `gh` sign-in, only on the owner's click.
// "Send it to Crew": forks the public Crew repo without cloning, pushes android/<name> or idea/<name>
// to the person's OWN fork (never force, never the main repo), and opens a pull request.
// "From others": read-only list of open pull requests, only when signed in as the repository owner.
// Crew never reads gh's token; git asks gh for it.
//
// What the owner-only guard does: the route answers only this computer and no web page, there is no agent, room or
// Alfred route to it, and it refuses when this server itself was started from inside an agent run (CREW_RUN).
// What it does not do: a program on this computer with a full shell can read Crew's token file and call the route,
// or call gh and git itself. Only the tool's own permissions stop that.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { windowsResolver } from './projects/cli.mjs';
import { gitMissing, remoteKey } from './projects/git.mjs';
import { scanOutgoing, secretIn } from './projects/scan.mjs';
import { applyPlaceholders, isBinaryBuffer, isForbiddenName, localIdentityWords, scanLine } from '../tools/public.mjs';

export const UPSTREAM_URL = 'https://github.com/abobakermohammadi/crew';
export const UPSTREAM_REPO = new URL(UPSTREAM_URL).pathname.replace(/^\/+|\.git$/g, '');
export const UPSTREAM_OWNER = UPSTREAM_REPO.split('/')[0];

const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const CONTRIB_NAME = /^[a-z0-9][a-z0-9-]{0,49}$/;
const GH_PAGE = 'https://cli.github.com';
const SIGN_IN = `Not signed in to GitHub. In Terminal, run: gh auth login (help: ${GH_PAGE})`;
const NO_GH = `GitHub’s own tool is not installed. Get it from ${GH_PAGE} or run: brew install gh`;
// The same two, in a PC's words.
const PC_SIGN_IN = `Not signed in to GitHub. Open a command prompt, run: gh auth login, then try again. GitHub’s tool: ${GH_PAGE}`;
const PC_NO_GH = `GitHub’s own tool is not installed. Get it from ${GH_PAGE} and try again.`;

const ANDROID_SKIP_DIRS = new Set(['.git', 'build', '.build', '.gradle', '.idea', 'download', 'node_modules', 'captures', '.cxx']);
const ANDROID_SKIP_NAMES = new Set(['.DS_Store', 'local.properties']);
const ANDROID_SKIP_EXT_RE = /\.(apk|aab|keystore|jks|hprof|iml)$/i;
const ANDROID_ALLOWED_BINARY = [
  /^gradle\/wrapper\/gradle-wrapper\.jar$/,
  /^pages\/[a-z0-9_-]+\.png$/,
  /^app\/src\/main\/res\/.+\.(png|webp)$/i,
];
const TEXT_REPLACE_EXT_RE = /\.(swift|xcconfig|plist|entitlements|sh|mjs|js|ts|json|jsonc|md|txt|kt|kts|xml|css|html|ps1|cmd|template|properties|gradle)$/i;

export function sanitizeContribName(raw, fallback = 'change') {
  const s = String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  return CONTRIB_NAME.test(s) ? s : fallback;
}

function defaultNote() {
  return 'What changed:\n\nTried on (phone or computer):\n\nWhat does not work yet:\n';
}

function isAndroidAllowedBinary(relNorm) {
  return ANDROID_ALLOWED_BINARY.some((re) => re.test(relNorm));
}

function collectAndroidFiles(rootDir) {
  const files = [];
  const walk = (rel) => {
    const full = rel ? path.join(rootDir, rel) : rootDir;
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (ANDROID_SKIP_DIRS.has(entry.name)) continue;
        walk(rel ? path.join(rel, entry.name) : entry.name);
      } else if (entry.isFile()) {
        if (ANDROID_SKIP_NAMES.has(entry.name) || ANDROID_SKIP_EXT_RE.test(entry.name)) continue;
        files.push(rel ? path.join(rel, entry.name) : entry.name);
      }
    }
  };
  walk('');
  return files;
}

function countReplacements(before, after) {
  return before === after ? 0 : 1;
}

function scanContent(text, relNorm, denyWords, what) {
  const pem = /-----BEGIN [A-Z0-9 ]*(PRIVATE KEY|CERTIFICATE)-----[\r\n]+[A-Za-z0-9+/=]{20,}/.exec(text);
  if (pem) {
    const line = text.slice(0, pem.index).split(/\r?\n/).length;
    throw new Failure(409, `Stopped: a private key or certificate is in ${relNorm} line ${line}. Nothing was ${what}.`);
  }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const reason = secretIn(lines[i]) || scanLine(lines[i], { denyWords });
    if (reason) {
      throw new Failure(409, `Stopped: ${reason} is in ${relNorm} line ${i + 1}. Nothing was ${what}.`);
    }
  }
}

export function findGh(env, platform = process.platform) {
  if (env.CREW_GH) return env.CREW_GH;
  if (platform === 'win32') {
    const get = (name) => env[Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())];
    const found = windowsResolver({ env, home: get('USERPROFILE') || os.homedir() })('gh');
    if (found && !found.pre.length) return found.cmd;
    // Its installer's folder, for a server that started before PATH had it.
    return [get('ProgramFiles') && path.join(get('ProgramFiles'), 'GitHub CLI'), get('LOCALAPPDATA') && path.join(get('LOCALAPPDATA'), 'Programs', 'GitHub CLI')]
      .filter(Boolean).map((d) => path.join(d, 'gh.exe')).find((f) => fs.existsSync(f)) || null;
  }
  return [...String(env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin']
    .filter(Boolean).map((d) => path.join(d, 'gh')).find((f) => fs.existsSync(f)) || null;
}

export function createShare({
  env = process.env,
  git,
  folderOf,
  scan = scanOutgoing,
  platform = process.platform,
  upstream = env.CREW_UPSTREAM_REPO || UPSTREAM_REPO,
  upstreamUrl = env.CREW_UPSTREAM_URL || UPSTREAM_URL,
  denyWords = null,
  includeLocalIdentity = true,
}) {
  const pc = platform === 'win32';
  const upstreamOwner = String(upstream).split('/')[0];
  const gh = (args, cwd, timeout = 120_000) => new Promise((resolve) => {
    const bin = findGh(env, platform);
    if (!bin) return resolve({ ok: false, out: '', missing: true });
    execFile(bin, args, { cwd, env: { ...env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, timeout, maxBuffer: 4 << 20, windowsHide: true },
      (error, out) => resolve({ ok: !error, out: String(out).trim(), missing: error?.code === 'ENOENT' }));
  });
  const json = (text, other) => {
    try {
      return JSON.parse(text);
    } catch {
      return other;
    }
  };
  const run = async (cwd, args) => {
    const r = await git.attempt(cwd, args);
    return r.ok ? r.stdout.trim() : null;
  };
  const activeDenyWords = () => {
    if (Array.isArray(denyWords)) return denyWords;
    return includeLocalIdentity ? localIdentityWords() : [];
  };

  async function facts(body) {
    const cwd = await folderOf(body);
    if (!cwd || !fs.existsSync(cwd)) throw new Failure(404, 'That project is not there any more.');
    if (!(await git.found(cwd))) throw new Failure(409, gitMissing(platform));
    if ((await run(cwd, ['rev-parse', '--show-toplevel'])) === null) throw new Failure(409, 'This folder is not a git project.');
    const branch = await run(cwd, ['symbolic-ref', '--short', 'HEAD']);
    const sha = await run(cwd, ['rev-parse', 'HEAD']);
    if (!branch || !sha) throw new Failure(409, 'There is no branch with a commit to share.');
    const who = await gh(['api', 'user', '--jq', '.login'], cwd, 30_000);
    if (who.missing) throw new Failure(409, pc ? PC_NO_GH : NO_GH);
    if (!who.ok || !who.out) throw new Failure(409, pc ? PC_SIGN_IN : SIGN_IN);
    const origin = await git.originUrl(cwd);
    return { cwd, branch, sha, account: who.out, origin };
  }

  /** The repository behind `origin`; it has to be private. */
  async function repo(cwd) {
    const r = await gh(['repo', 'view', '--json', 'visibility,url,name'], cwd, 30_000);
    const found = r.ok ? json(r.out, null) : null;
    if (!found) throw new Failure(409, 'The repository this project points to could not be read. Nothing was pushed.');
    if (found.visibility !== 'PRIVATE') throw new Failure(409, 'The repository this project points to is public. Crew shares private ones only.');
    return found;
  }

  async function look(body) {
    const f = await facts(body);
    const listed = await run(f.cwd, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']);
    const waiting = await run(f.cwd, ['status', '--porcelain', '-z']);
    const there = f.origin ? await repo(f.cwd) : null;
    return {
      account: f.account, branch: f.branch, exists: !!there, ...(there ? { url: there.url } : {}),
      name: there?.name || path.basename(f.cwd).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'project',
      files: listed ? listed.split('\0').filter(Boolean).length : 0,
      uncommitted: waiting ? waiting.split('\0').filter(Boolean).length : 0,
    };
  }

  async function share(body) {
    if (env.CREW_RUN) throw new Failure(403, 'Sharing is the owner’s own click.');
    const f = await facts(body);
    // Before anything leaves: every commit that would go.
    await scan(git, f.cwd, f.sha);
    if (!f.origin) {
      const name = String(body.name || '');
      if (!NAME.test(name)) throw new Failure(400, 'Use letters, numbers, dot, dash or underscore for the name.');
      // Made empty first, so that what is pushed is exactly what was checked.
      if (!(await gh(['repo', 'create', name, '--private', '--source', '.', '--remote', 'origin'], f.cwd)).ok) {
        throw new Failure(409, 'GitHub did not make the repository. The name may be taken.');
      }
    }
    const there = await repo(f.cwd);
    const pushed = await git.pushShared(f.cwd, f.sha, f.branch, findGh(env, platform));
    if (!pushed.ok) throw new Failure(409, 'The push was refused. Nothing on GitHub was overwritten.');
    return { url: there.url, branch: f.branch };
  }

  // ---- Send it to Crew (public fork + PR) ----

  function checkAndroidFiles(rootDir, files, deny) {
    let replaced = 0;
    for (const rel of files) {
      const norm = rel.split(path.sep).join('/');
      const badName = isForbiddenName(norm);
      if (badName) throw new Failure(409, `Stopped: ${norm} (${badName}). Nothing was sent.`);
      const full = path.join(rootDir, rel);
      const buf = fs.readFileSync(full);
      if (isBinaryBuffer(buf, norm)) {
        if (!isAndroidAllowedBinary(norm)) {
          throw new Failure(409, `Stopped: ${norm} (disallowed binary file). Nothing was sent.`);
        }
        continue;
      }
      const raw = buf.toString('utf8');
      const cleaned = TEXT_REPLACE_EXT_RE.test(norm) ? applyPlaceholders(raw) : raw;
      replaced += countReplacements(raw, cleaned);
      scanContent(cleaned, norm, deny, 'sent');
    }
    return replaced;
  }

  function copyAndroidCleaned(srcRoot, destRoot, files, deny) {
    let replaced = 0;
    for (const rel of files) {
      const norm = rel.split(path.sep).join('/');
      const badName = isForbiddenName(norm);
      if (badName) throw new Failure(409, `Stopped: ${norm} (${badName}). Nothing was sent.`);
      const src = path.join(srcRoot, rel);
      const dest = path.join(destRoot, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const buf = fs.readFileSync(src);
      if (isBinaryBuffer(buf, norm)) {
        if (!isAndroidAllowedBinary(norm)) {
          throw new Failure(409, `Stopped: ${norm} (disallowed binary file). Nothing was sent.`);
        }
        fs.writeFileSync(dest, buf);
      } else {
        const raw = buf.toString('utf8');
        const cleaned = TEXT_REPLACE_EXT_RE.test(norm) ? applyPlaceholders(raw) : raw;
        replaced += countReplacements(raw, cleaned);
        scanContent(cleaned, norm, deny, 'sent');
        fs.writeFileSync(dest, cleaned, 'utf8');
      }
    }
    return replaced;
  }

  async function scanIdeaOrAndroidCommits(cwd, sha, kind, deny) {
    await scan(git, cwd, sha, {
      what: 'sent',
      checkFile: (rel) => {
        const norm = rel.split(path.sep).join('/');
        if (kind === 'android') {
          const first = norm.split('/')[0];
          if (ANDROID_SKIP_DIRS.has(first) || ANDROID_SKIP_NAMES.has(path.basename(norm)) || ANDROID_SKIP_EXT_RE.test(norm)) return null;
        }
        return isForbiddenName(norm);
      },
      // For Android staging, owner bundle/team IDs are replaced before copying, so check the cleaned line.
      // For idea commits, check the exact line so private IDs are refused rather than silently sent.
      checkLine: (line) => scanLine(kind === 'android' ? applyPlaceholders(line) : line, { denyWords: deny }),
    });
  }

  async function contribFileCount(cwd, kind) {
    if (kind === 'android') return collectAndroidFiles(cwd).length;
    const changed = await run(cwd, ['log', '--no-renames', '--diff-filter=AM', '--name-only', '--format=', 'HEAD', '--not', '--remotes=origin']);
    if (changed) {
      const unique = new Set(changed.split('\n').map((s) => s.trim()).filter(Boolean));
      if (unique.size > 0) return unique.size;
    }
    const listed = await run(cwd, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']);
    return listed ? listed.split('\0').filter(Boolean).length : 0;
  }

  async function sendLook(body) {
    const f = await facts(body);
    const kind = body.android ? 'android' : 'idea';
    const rawName = body.name || (kind === 'android' ? `${f.account}-android` : path.basename(f.cwd));
    const name = sanitizeContribName(rawName, kind === 'android' ? 'my-android' : 'my-idea');
    const branch = `${kind}/${name}`;
    const deny = activeDenyWords();
    await scanIdeaOrAndroidCommits(f.cwd, f.sha, kind, deny);
    let replaced = 0;
    let files;
    if (kind === 'android') {
      const list = collectAndroidFiles(f.cwd);
      if (!list.length) throw new Failure(409, 'There are no Android source files to send.');
      replaced = checkAndroidFiles(f.cwd, list, deny);
      files = list.length;
    } else {
      files = await contribFileCount(f.cwd, kind);
    }
    const waiting = await run(f.cwd, ['status', '--porcelain', '-z']);
    const uncommitted = waiting ? waiting.split('\0').filter(Boolean).length : 0;
    const base = `This will be public. Everybody can see it on GitHub in your fork (${f.account}/crew, branch ${branch}, ${files} ${files === 1 ? 'file' : 'files'}) and in a pull request to ${upstream}.`;
    const extra = replaced ? ` Replaced ${replaced} private ${replaced === 1 ? 'ID' : 'IDs'} with placeholders.` : '';
    return {
      account: f.account,
      kind,
      name,
      branch,
      fork: `${f.account}/crew`,
      target: upstream,
      files,
      public: true,
      replaced,
      uncommitted,
      title: kind === 'android' ? `Android app: ${name}` : `Idea: ${name}`,
      note: defaultNote(),
      plain: base + extra,
    };
  }

  async function send(body) {
    if (env.CREW_RUN) throw new Failure(403, 'Sending to Crew is your own click.');
    const kind = body.android ? 'android' : 'idea';
    const name = String(body.name || '');
    if (!CONTRIB_NAME.test(name)) {
      throw new Failure(400, 'Use lowercase letters, numbers, and dashes for the branch name.');
    }
    const branch = `${kind}/${name}`;
    const title = String(body.title || (kind === 'android' ? `Android app: ${name}` : `Idea: ${name}`)).trim().slice(0, 120);
    const note = String(body.note || defaultNote()).trim().slice(0, 8000);
    if (!title) throw new Failure(400, 'Add a short title before sending.');
    const deny = activeDenyWords();

    scanContent(title, 'the pull request title', deny, 'sent');
    scanContent(note, 'the pull request note', deny, 'sent');
    const f = await facts(body);
    // Check every commit before forking or pushing anything.
    await scanIdeaOrAndroidCommits(f.cwd, f.sha, kind, deny);
    let androidFiles = null;
    if (kind === 'android') {
      androidFiles = collectAndroidFiles(f.cwd);
      if (!androidFiles.length) throw new Failure(409, 'There are no Android source files to send.');
      checkAndroidFiles(f.cwd, androidFiles, deny);
    }

    // Fork upstream without cloning.
    const forked = await gh(['repo', 'fork', upstream, '--clone=false'], f.cwd, 120_000);
    if (!forked.ok) throw new Failure(409, 'GitHub could not fork Crew into your account. Nothing was pushed.');

    const forkName = `${f.account}/crew`;
    const view = await gh(['repo', 'view', forkName, '--json', 'nameWithOwner,url'], f.cwd, 30_000);
    const forkInfo = view.ok ? json(view.out, null) : null;
    if (!forkInfo || !forkInfo.url || !forkInfo.nameWithOwner) {
      throw new Failure(409, 'Could not read your fork on GitHub. Nothing was pushed.');
    }
    if (forkInfo.nameWithOwner.toLowerCase() === String(upstream).toLowerCase()) {
      throw new Failure(403, 'Crew never pushes to the main Crew repository.');
    }
    if (!forkInfo.nameWithOwner.toLowerCase().startsWith(`${f.account.toLowerCase()}/`)) {
      throw new Failure(403, 'Crew only pushes to your own fork.');
    }
    if (remoteKey(forkInfo.url) === remoteKey(upstreamUrl)) {
      throw new Failure(403, 'Crew never pushes to the main Crew repository.');
    }

    const binGh = findGh(env, platform);
    if (kind === 'android') {
      const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-send-'));
      try {
        await git.fetchMain(stage, upstreamUrl, binGh);
        const dest = path.join(stage, 'community', 'android', name);
        fs.mkdirSync(dest, { recursive: true });
        copyAndroidCleaned(f.cwd, dest, androidFiles, deny);
        const sha = await git.commitStage(stage, branch, title);
        const pushed = await git.pushForkBranch(stage, sha, branch, binGh, forkInfo.url, upstreamUrl);
        if (!pushed.ok) throw new Failure(409, 'The push to your fork was refused. Nothing was overwritten.');
      } finally {
        fs.rmSync(stage, { recursive: true, force: true });
      }
    } else {
      const pushed = await git.pushForkBranch(f.cwd, f.sha, branch, binGh, forkInfo.url, upstreamUrl);
      if (!pushed.ok) throw new Failure(409, 'The push to your fork was refused. Nothing was overwritten.');
    }

    const pr = await gh([
      'pr', 'create',
      '--repo', upstream,
      '--head', `${f.account}:${branch}`,
      '--base', 'main',
      '--title', title,
      '--body', note,
    ], f.cwd, 120_000);
    if (!pr.ok || !pr.out) {
      throw new Failure(409, 'Your branch was pushed to your fork, but the pull request could not be opened.');
    }
    const url = pr.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) || '';
    return { url, branch, fork: forkInfo.nameWithOwner, target: upstream };
  }

  // ---- Owner's Settings > "From others" (read only, owner only) ----

  async function fromOthers() {
    const cwd = os.tmpdir();
    const who = await gh(['api', 'user', '--jq', '.login'], cwd, 30_000);
    if (who.missing) return { owner: false, pulls: [], message: pc ? PC_NO_GH : NO_GH };
    if (!who.ok || !who.out) return { owner: false, pulls: [], message: pc ? PC_SIGN_IN : SIGN_IN };
    if (who.out.toLowerCase() !== upstreamOwner.toLowerCase()) return { owner: false, pulls: [] };
    const r = await gh(['pr', 'list', '--repo', upstream, '--state', 'open', '--limit', '50', '--json', 'number,title,author,files,url'], cwd, 30_000);
    if (!r.ok) throw new Failure(409, 'Could not read open pull requests from GitHub.');
    const pulls = json(r.out, [])
      .filter((p) => p && typeof p.url === 'string' && p.url.startsWith('https://github.com/'))
      .map((p) => ({
        number: Number(p.number) || 0,
        title: String(p.title || ''),
        author: String(p.author?.login || 'unknown'),
        files: Array.isArray(p.files) ? p.files.map((f) => String(f?.path || '')).filter(Boolean).slice(0, 50) : [],
        fileCount: Array.isArray(p.files) ? p.files.length : 0,
        url: p.url,
      }));
    return { owner: true, repo: upstream, pulls };
  }

  async function lastRun(cwd) {
    const branch = await run(cwd, ['symbolic-ref', '--short', 'HEAD']);
    const r = await gh(['run', 'list', '--branch', branch || 'main', '--limit', '1', '--json', 'databaseId,status,conclusion'], cwd, 30_000);
    return r.ok ? json(r.out, [])[0] ?? null : null;
  }

  /** The APK build of the Android project, and its download into the project's own folder. */
  async function apk(body, fetch) {
    const cwd = await folderOf({ android: true });
    if (!cwd) throw new Failure(404, 'There is no Android project yet.');
    const last = await lastRun(cwd);
    const state = !last ? 'none' : last.status !== 'completed' ? 'building' : last.conclusion === 'success' ? 'green' : 'failed';
    if (!fetch) return { state };
    if (state !== 'green' || !Number.isInteger(last.databaseId)) throw new Failure(409, 'The app is not built yet.');
    const into = path.join(cwd, 'download', String(last.databaseId));
    if (!fs.existsSync(into)) {
      // Kept out of git, so a download is never shared back.
      const skip = path.join(cwd, '.git', 'info', 'exclude');
      fs.mkdirSync(path.dirname(skip), { recursive: true });
      if (!fs.existsSync(skip) || !fs.readFileSync(skip, 'utf8').includes('/download/')) fs.appendFileSync(skip, '\n/download/\n');
      if (!(await gh(['run', 'download', String(last.databaseId), '-D', into], cwd, 600_000)).ok) {
        fs.rmSync(into, { recursive: true, force: true });
        throw new Failure(409, 'The download did not finish. Try again.');
      }
    }
    return { state, folder: into };
  }

  return {
    act(body = {}) {
      if (body.do === 'look') return look(body);
      if (body.do === 'share') return share(body);
      if (body.do === 'sendLook') return sendLook(body);
      if (body.do === 'send') return send(body);
      if (body.do === 'fromOthers') return fromOthers();
      if (body.do === 'apk') return apk(body, false);
      if (body.do === 'download') return apk(body, true);
      throw new Failure(400, 'Unknown request.');
    },
  };
}
