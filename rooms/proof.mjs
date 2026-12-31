// What can show that a round is better: a test command the project already has. It is only ever run
// sandboxed (runner.check), and the owner can change it or turn it off.
import fs from 'node:fs';
import path from 'node:path';

const RUNNERS = ['npm', 'pnpm', 'yarn', 'bun', 'node', 'swift', 'pytest', 'python3', 'cargo', 'go', 'make', 'xcodebuild'];
const read = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};
const list = (d) => {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
};

export const testScript = (dir) => {
  try {
    const script = JSON.parse(read(path.join(dir, 'package.json'))).scripts?.test;
    return typeof script === 'string' && !/no test specified/.test(script) ? script : null;
  } catch {
    return null;
  }
};

export function detectCheck(dir) {
  if (testScript(dir)) return ['npm', 'test'];
  const top = list(dir);
  if (top.includes('Package.swift')) return ['swift', 'test'];
  if (top.includes('pytest.ini') || top.includes('conftest.py') || /\[tool\.pytest/.test(read(path.join(dir, 'pyproject.toml')))) return ['pytest', '-q'];
  if ([...top, ...list(path.join(dir, 'test'))].some((n) => /\.test\.[cm]?js$/.test(n))) return ['node', '--test'];
  return null;
}

/** A command the owner typed: one of the usual runners, as separate words. */
export const validCheck = (v) => Array.isArray(v) && v.length > 0 && v.length <= 8 && RUNNERS.includes(v[0]) &&
  v.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 200 && !/[\x00-\x1f]/.test(a));

// Files that are tests, or that decide which tests run and how.
const TEST_FILE = /(^|\/)(tests?|__tests__|spec|Tests)\/|[._-](test|spec)\.[cm]?[jt]sx?$|(^|\/)test([-_][^/]*)?\.[cm]?js$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|Tests?\.swift$/;
const CONFIG = /(^|\/)(\.npmrc|\.yarnrc(\.yml)?|bunfig\.toml|\.pnpmfile\.cjs|(jest|vitest|vite|playwright)\.config\.[cm]?[jt]s(on)?|\.mocharc[^/]*|conftest\.py|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|Package\.swift|Makefile|Cargo\.toml|go\.mod)$/;
export const NPM_CONFIG = /^(\.npmrc|\.yarnrc(\.yml)?|bunfig\.toml|\.pnpmfile\.cjs)$/;

const PACKAGE_RUNNERS = ['npm', 'pnpm', 'yarn', 'bun'];
const CODE = /\.([cm]?[jt]sx?|sh|bash|py)$/;

/**
 * What the command runs, read in `dir` (the code before the round): the package scripts it goes through,
 * and the files those scripts name, with what these pull in by a relative path.
 */
export function whatRuns(command, dir) {
  let pkg = {};
  try {
    pkg = JSON.parse(read(path.join(dir, 'package.json'))) || {};
  } catch {}
  const scripts = pkg.scripts || {};
  const names = new Set();
  const files = new Set();
  const inside = (file) => {
    const rel = path.relative(dir, path.resolve(dir, file));
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null;
  };
  function file(word, from = '') {
    const rel = inside(path.join(from, word));
    if (!rel || files.has(rel) || files.size > 500) return;
    const found = ['', '.js', '.mjs', '.cjs', '.ts', '.py', '.sh', '/index.js', '/index.mjs', '/index.ts'].map((end) => rel + end).find((f) => {
      try {
        return fs.statSync(path.join(dir, f)).isFile();
      } catch {
        return false;
      }
    });
    if (!found || files.has(found)) return;
    files.add(found);
    if (!CODE.test(found)) return;
    const text = read(path.join(dir, found));
    for (const m of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) file(m[1], path.dirname(found));
    if (/\.(sh|bash)$/.test(found)) words(text);
  }
  function words(text) {
    for (const word of String(text).split(/[\s;&|"'()<>=`]+/)) if (word && !word.startsWith('-')) file(word.replace(/^\.\//, ''));
  }
  function script(name) {
    for (const n of [`pre${name}`, name, `post${name}`]) {
      if (names.has(n) || !Object.hasOwn(scripts, n)) continue;
      names.add(n);
      const text = String(scripts[n]);
      words(text);
      for (const m of text.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)/g)) script(m[1]);
      // run-s, run-p and friends name scripts as plain words
      if (/\b(run-s|run-p|npm-run-all|concurrently)\b/.test(text)) for (const w of text.split(/[\s"']+/)) script(w.replace(/^npm:/, ''));
    }
  }
  if (PACKAGE_RUNNERS.includes(command[0])) script(command.find((w, i) => i && !w.startsWith('-') && w !== 'run') || 'test');
  command.slice(1).forEach((w) => file(w));
  if (command[0] === 'make') words(read(path.join(dir, 'Makefile')));
  return { scripts: names, files };
}

/** The parts of package.json that decide what a test run does. */
function testParts(dir, file, scripts) {
  try {
    const p = JSON.parse(typeof dir === 'function' ? dir(file) : read(path.join(dir, file)));
    return JSON.stringify([[...scripts].sort().map((n) => [n, p.scripts?.[n]]), p.scripts?.pretest, p.scripts?.test, p.scripts?.posttest, p.type, p.imports, p.babel, p.jest, p.vitest, p.mocha, p.ava]);
  } catch {
    return 'unreadable';
  }
}

/**
 * What a round did to the tests. `changes`: [[status, path]] from git. Adding a test is fine; changing or
 * removing one, anything the check runs, or anything that steers it, is the owner's call.
 * -> {restore:[paths to take from the base again], remove:[paths that were not there]}
 */
export function testChanges(changes, command, base, candidate) {
  const run = whatRuns(command, base);
  const restore = [];
  const remove = [];
  for (const [status, file] of changes) {
    const added = status === 'A';
    const isPackage = path.basename(file) === 'package.json';
    const counts = CONFIG.test(file) || /(^|\/)node_modules\//.test(file) ||
      (isPackage && !added && testParts(base, file, run.scripts) !== testParts(candidate, file, run.scripts)) ||
      (!added && (TEST_FILE.test(file) || run.files.has(file)));
    if (counts) (added ? remove : restore).push(file);
  }
  return { restore, remove };
}

// ---- tests that were only added to ----

const JS_TEST = /\.[cm]?[jt]sx?$/;
const IMPORT = /^import\s*\{([^{}]*)\}\s*from\s*(['"])([^'"]+)\2\s*;?$/;
const RESERVED = new Set(['test', 'it', 'describe', 'suite', 'assert', 'expect', 'process', 'console', 'globalThis', 'Object', 'Array', 'Promise', 'JSON']);
// Anything that could switch another test off, end the run or change what an assertion does.
const DANGEROUS = /\.(skip|only|todo)\b|\b(skip|only|todo)\s*:|\bprocess\b|\bexit\s*\(|\bmock\b|\bglobalThis\b|\b(before|after)(Each|All)?\s*\(|\b(assert|test|it|describe|expect)\s*(\.\s*\w+\s*)?=[^=]|\bprototype\b|\bObject\s*\.|\beval\b|\bFunction\s*\(|\bimport\s*\(|\brequire\b|\$\{/;

/**
 * The top-level statements of a script, without comments. null when that cannot be told for sure
 * (open string or bracket, or a regular expression or division that hides brackets or quotes).
 */
function statements(text) {
  const out = [];
  let now = '', depth = 0;
  const end = () => {
    if (now.trim()) out.push({ text: now.trim().replace(/[ \t]+$/gm, ''), slash: false });
    now = '';
  };
  let slashed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      now += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) return null;
      i = close + 1;
      now += ' ';
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      for (; j < text.length && text[j] !== c; j++) {
        if (text[j] === '\\') j++;
        else if (text[j] === '\n' && c !== '`') return null;
      }
      if (j >= text.length) return null;
      now += text.slice(i, j + 1);
      i = j;
    } else {
      now += c;
      if (c === '/') slashed = true;
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c) && --depth < 0) return null;
      if (!depth && (c === ';' || (c === '}' && /^[ \t]*(\r?\n|$)/.test(text.slice(i + 1))))) {
        end();
        if (slashed) (out.at(-1).slash = true), (slashed = false);
      }
    }
  }
  end();
  return depth ? null : out;
}

/** An import that only gained names from the same file. */
function gained(was, now) {
  const [a, b] = [IMPORT.exec(was), IMPORT.exec(now)];
  if (!a || !b || a[3] !== b[3]) return false;
  const names = (s) => s.split(',').map((n) => n.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const [old, next] = [names(a[1]), names(b[1])];
  return old.every((n) => next.includes(n)) && next.every((n) => old.includes(n) || (/^[A-Za-z_$][\w$]*$/.test(n) && !RESERVED.has(n)));
}

/**
 * How many tests `now` adds to `was`, if adding is all it does: every old statement is still there, in
 * order (an import may gain names), and everything new is a plain test. null: ask the owner.
 */
export function onlyAdds(was, now) {
  const [old, next] = [statements(String(was)), statements(String(now))];
  if (!old || !next) return null;
  let at = 0;
  let added = 0;
  for (const s of next) {
    if (at < old.length && (s.text === old[at].text || gained(old[at].text, s.text))) {
      at++;
      continue;
    }
    if (!/^(await\s+)?(test|it|describe)\s*\(/.test(s.text) || !/\)\s*;?$/.test(s.text) || s.slash || DANGEROUS.test(s.text)) return null;
    added += Math.max(1, (s.text.match(/(^|[^\w.'"`])(test|it)\s*\(/g) || []).length);
  }
  return at === old.length ? added : null;
}

/**
 * Sorts what a round did to the tests. `restore`/`remove` are testChanges() for it. `was(file)` and
 * `now(file)` read it before and after. -> {ask:[files the owner must see], added: number of new tests}
 */
export function sortChanges({ restore, remove }, was, now) {
  const ask = [...remove]; // anything new that steers the run
  let added = 0;
  for (const file of restore) {
    const after = now(file);
    const n = after !== null && TEST_FILE.test(file) && JS_TEST.test(file) && !/helper|fixture|mock|setup|util|support/i.test(file) ? onlyAdds(was(file), after) : null;
    if (n === null) ask.push(file);
    else added += n;
  }
  return { ask, added };
}

/** How many tests passed, as the usual runners print it; null when it cannot be told. */
export function countPassed(out) {
  const text = String(out).replace(/\x1b\[[0-9;]*m/g, '');
  const all = (re) => [...text.matchAll(re)].reduce((sum, m) => sum + Number(m[1]), 0);
  for (const re of [/^(?:ℹ|#) pass (\d+)/gm, /^Tests:.*?(\d+) passed/gm, /\b(\d+) passed\b/g]) if (re.test(text)) return (re.lastIndex = 0), all(re);
  const swift = /Test run with (\d+) tests?.*passed/.exec(text) || /Executed (\d+) tests?, with 0 failures/.exec(text);
  return swift ? Number(swift[1]) : null;
}

export const isTest = (file) => TEST_FILE.test(file);
