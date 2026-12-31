// "Make the Android app": the kit (android-kit/) is copied into a new folder, committed, and an agent is
// started there with PROMPT.md as its first words. A second click opens the same project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { gitMissing } from './projects/git.mjs';

/** Ticked and all steps in STEPS.md, written as "## [x]" or "- [ ]". */
export function steps(text) {
  const all = [...String(text).matchAll(/^\s*(?:#+|[-*]|\d+\.)\s+\[([ xX])\]/gm)];
  return { step: all.filter((m) => m[1] !== ' ').length, of: all.length };
}

export function createAndroid({ dir, home, env = process.env, kit = env.CREW_ANDROID_KIT || path.join(import.meta.dirname, '..', 'android-kit'), start, sessions, git, platform = process.platform }) {
  const file = path.join(dir, 'android.json');
  const saved = () => {
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      return fs.statSync(s.folder).isDirectory() ? s : null;
    } catch {
      return null;
    }
  };
  const save = (s) => fs.writeFileSync(file, JSON.stringify(s), { mode: 0o600 });
  const read = (folder, name) => {
    try {
      return fs.readFileSync(path.join(folder, name), 'utf8');
    } catch {
      return '';
    }
  };

  async function status() {
    const s = saved();
    // A PC has no "~": the whole path, in its own style.
    if (!s) return { state: 'none', where: platform === 'win32' ? path.join(home, 'Work', 'Active', 'crew-android') : '~/Work/Active/crew-android' };
    const { step, of } = steps(read(s.folder, 'STEPS.md'));
    const real = fs.realpathSync(s.folder);
    const chat = (await sessions()).find((x) => (s.sessionId ? x.id === s.sessionId : x.cwd && fs.existsSync(x.cwd) && fs.realpathSync(x.cwd) === real));
    return { state: of && step === of ? 'done' : 'building', step, of, name: path.basename(s.folder), started: !!s.started, ...(chat?.agent ? { agent: chat.agent } : {}) };
  }

  async function create() {
    if (!fs.existsSync(path.join(kit, 'PROMPT.md'))) throw new Failure(503, 'The Android kit is missing from this Crew.');
    if (!(await git.found(home))) throw new Failure(503, gitMissing(platform));
    const base = path.join(home, 'Work', 'Active');
    fs.mkdirSync(base, { recursive: true });
    let folder = '';
    for (let n = 1; n < 100 && !folder; n++) {
      const next = path.join(base, n === 1 ? 'crew-android' : `crew-android-${n}`);
      try {
        fs.mkdirSync(next);
        folder = next;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
    if (!folder) throw new Failure(409, 'There is no free folder name for it.');
    fs.cpSync(kit, folder, { recursive: true, filter: (from) => !['.git', '.DS_Store'].includes(path.basename(from)) });
    // The ready project belongs at the top, beside the spec: a small model never has to move it.
    const template = path.join(folder, 'template');
    if (fs.existsSync(template)) {
      for (const name of fs.readdirSync(template)) fs.renameSync(path.join(template, name), path.join(folder, name));
      fs.rmdirSync(template);
    }
    // A released server has the reference files already; from the repository they are made now.
    if (!fs.existsSync(path.join(folder, 'reference'))) {
      try {
        const { fillReference } = await import('./android-reference.mjs');
        fillReference(folder);
      } catch {
        console.error('crew: the Android kit goes without reference files');
      }
    }
    await git.newRepo(folder, 'Android kit from Crew');
    return folder;
  }

  let running;
  async function begin({ harness, model, effort, account } = {}) {
    let s = saved();
    if (s?.started) return status();
    if (!s) save((s = { folder: await create(), request: crypto.randomUUID() }));
    const result = await start(s.folder, { harness, model, effort, account, task: read(s.folder, 'PROMPT.md'), requestId: s.request });
    save({ ...s, started: true, ...(result?.sessionId ? { sessionId: result.sessionId } : {}) });
    return status();
  }

  return {
    status,
    folder: () => saved()?.folder ?? null,
    start(body = {}) {
      if (body.do !== 'start') throw new Failure(400, 'Unknown request.');
      // Two clicks at once are one.
      return (running ??= begin(body).catch((e) => {
        const s = saved();
        // A start that surely did not happen gets a new number for the next try.
        if (s && !e.ambiguous) save({ ...s, request: crypto.randomUUID() });
        throw e;
      }).finally(() => (running = null)));
    },
  };
}
