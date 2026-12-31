import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { routeFor, assets, saveView } from '../app.mjs';
import { serverFiles, FILES } from '../install.mjs';
import { applyWindowsUpdate, launchRunner } from '../update-runner.mjs';
import { struggles } from '../../web/struggles.mjs';
import { welcome } from '../../web/welcome.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
function temp(t) {
  const dir = fs.mkdtempSync(path.join(root, '.review-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('standalone ships local imports and accepts web routes', () => {
  // The bundled copies in lib/ are shipped too (FILES), so an import of them from health and processes is fine.
  const files = new Set([...serverFiles(root), 'windows/health.mjs', 'windows/processes.mjs', ...FILES.filter((f) => f.startsWith('lib/')).map((f) => `windows/${f}`)]);
  for (const f of files) {
    if (!f.endsWith('.mjs') || f.startsWith('gateway/vendor/')) continue;
    for (const [, rel] of read(f).matchAll(/from ['"](\.\.?\/[^'"]+)['"]/g))
      assert.ok(files.has(path.posix.join(path.posix.dirname(f), rel)), f + ' ' + rel);
  }
  for (const asset of assets.filter(f => f.endsWith('.mjs'))) {
    const source = read('web/' + asset);
    for (const [, f] of source.matchAll(/(?:from |import\()['"]\.\/([^'"]+)['"]/g))
      assert.ok(FILES.includes('web/' + f), f);
    for (const [, method, name] of source.matchAll(/(?<!\.)\b(get|post)\('([\w/-]+)'(?=[,)])/g))
      assert.ok(routeFor(method.toUpperCase(), '/v1/' + name, true), asset + ' ' + name);
  }
  for (const name of ['pc/clean', 'update', 'share', 'setup']) assert.equal(routeFor('POST', '/v1/' + name), undefined);
  assert.match(read('windows/setup.ps1'), /runtime\\node.exe[\s\S]+Get-Command node.exe/);
  const helper = read('windows/helper.mjs');
  assert.ok(helper.indexOf(" 'connected.pid'") > helper.indexOf('window.connect(config)'));
});

test('a failed preference write leaves the previous drafts intact', t => {
  const file = path.join(temp(t), 'view.json');
  saveView(file, { drafts: { a: 'keep' } });
  fs.mkdirSync(file + '.tmp');
  assert.throws(() => saveView(file, {}));
  assert.equal(JSON.parse(fs.readFileSync(file)).drafts.a, 'keep');
});

test('update job runs outside gateway parent tree', async t => {
  const dir = temp(t);
  const script = path.join(dir, 'fake job.mjs');
  const result = path.join(dir, 'result');
  fs.writeFileSync(script, "import fs from 'node:fs'; fs.writeFileSync(process.argv[3], String(process.ppid));");
  launchRunner(process.execPath, script, result, dir);
  for (let i = 0; i < 100 && !fs.existsSync(result); i++) await delay(25);
  assert.notEqual(Number(fs.readFileSync(result)), process.pid);
});

test('rollback never overwrites a running version', async t => {
  let stops = 0;
  const dir = temp(t);
  await assert.rejects(applyWindowsUpdate({ stagingDir: dir, installDir: dir,
    extract(_, out) { fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'helper.mjs'), ''); },
    backup() {}, stop: () => ++stops === 1, installStep() { throw Error(); },
    restore: () => assert.fail('restored while running'),
  }), /still running/);
});

test('public send screens title and note before any repository operation', async () => {
  const { createShare } = await import('../../gateway/share.mjs');
  const share = createShare({ env: {}, denyWords: ['privateword'], folderOf: () => assert.fail('opened repo') });
  for (const field of ['title', 'note'])
    await assert.rejects(share.act({ do: 'send', name: 'idea', [field]: 'privateword' }), /Nothing was sent/);
});

function browser(t) {
  const node = tag => ({ tag, children: [], append(...kids) { this.children.push(...kids); },
    setAttribute() {}, select() {}, remove() {}, getContext: () => ({ fillRect() {} }) });
  const notice = {};
  globalThis.document = { createElement: node, querySelector: () => notice, body: node('body'), execCommand: () => false };
  t.after(() => delete globalThis.document);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const walk = items => items.flat(Infinity).flatMap(x => x?.children ? [x, ...walk(x.children)] : []);
  return { notice, find: (items, label) => walk(items).find(x => x.tag === label || x.children.includes(label)) };
}

test('Struggles retries failed reads, keeps unsaved text and refuses failed clipboard copies', async t => {
  const { find, notice } = browser(t);
  let reads = 0, writes = 0;
  const data = { count: 1, text: 'summary', lines: [{ text: 'saved' }] };
  const ui = struggles({ redraw() {}, get: async () => {
    if (++reads === 1) throw Error('offline');
    return data;
  }, post: async () => { writes++; throw Error('save failed'); } });
  await ui.load();
  await find(ui.page(), 'Try again').onclick();
  assert.equal(reads, 2);
  const input = find(ui.page(), 'input');
  input.value = 'draft';
  input.oninput();
  await find(ui.page(), 'Add').onclick();
  assert.equal(find(ui.page(), 'input').value, 'draft');
  await find(ui.page(), 'Send').onclick();
  assert.match(notice.textContent, /Could not copy/);
  assert.equal(writes, 1);
});

test('welcome retries a transient failure while checking sign-in', async t => {
  const { find } = browser(t);
  let polls = 0;
  const state = { tools: [{ id: 'agy', name: 'Antigravity', installed: true }], accounts: [] };
  const page = welcome({ alone: true, redraw() {}, post: async () => state, get: async name => {
    if (name === 'logins' && ++polls === 2) throw Error('offline');
    return state;
  } });
  const typeOut = async () => {
    for (let i = 0; i < 4; i++) {
      t.mock.timers.tick(500);
      await delay(0);
    }
  };
  page();
  await delay(0);
  await typeOut();
  find([page()], 'Keep going').onclick();
  await typeOut();
  await delay(0);
  await find([page()], 'Open to sign in').onclick();
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(3000);
    await delay(0);
  }
  assert.equal(polls, 3);
});

test('an added line starting with two plus signs is still scanned', async () => {
  const { scanOutgoing } = await import('../../gateway/projects/scan.mjs');
  const diff = 'diff --git a/a b/a\n+++ b/a\n@@ -0,0 +1 @@\n+++ sk-' + 'x'.repeat(30);
  const git = { attempt: async (_, args) => ({ ok: true, stdout: args.includes('-p') ? diff : 'a' }) };
  await assert.rejects(scanOutgoing(git, '.', 'head'), /key/);
  assert.equal(read('gateway/projects/scan.mjs'), read('windows/lib/projects/scan.mjs'));
});

test('desktop and standalone resolve the update runner inside their own package', async t => {
  const { copyServer } = await import('../install.mjs');
  const dir = temp(t);
  const source = path.join(dir, 'source');
  fs.mkdirSync(path.join(source, 'server/gateway'), { recursive: true });
  for (const f of ['health.mjs', 'processes.mjs']) fs.writeFileSync(path.join(source, f), '');
  fs.writeFileSync(path.join(dir, 'update-runner.mjs'), 'export const runDetachedUpdate = 42;');
  copyServer(source, dir);
  const imports = [...read('gateway/update.mjs').matchAll(/import\('([^']+update-runner.mjs)'\)/g)];
  assert.equal(imports.length, 1);
  const rel = path.posix.join('gateway', imports[0][1]);
  assert.equal(rel, 'windows/update-runner.mjs');
  assert.ok(fs.existsSync(path.join(root, rel)));
  const { pathToFileURL } = await import('node:url');
  assert.equal((await import(pathToFileURL(path.join(dir, 'server', rel)))).runDetachedUpdate, 42);
});
