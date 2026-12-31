import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect, address } from './page.mjs';

const exec = promisify(execFile);
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const binary = path.join(import.meta.dirname, 'node_modules/@agent-browser', 'cli-darwin-' + process.arch, 'bin/agent-browser');
const locked = dir => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const s = fs.lstatSync(dir);
  if (!s.isDirectory() || s.uid !== process.getuid() || fs.realpathSync(dir) !== dir) throw Error();
  fs.chmodSync(dir, 0o700);
  return dir;
};
export async function profileRoot() {
  const root = locked(path.join(os.homedir(), 'Library/Application Support/Crew Browser'));
  // Refuse persistence if exclusion fails. Never export or back up profile data.
  // Usually it is set already. The first time, macOS can take many seconds on a busy Mac.
  const excluded = () => exec('/usr/bin/xattr', ['-p', 'com.apple.metadata:com_apple_backup_excludeItem', root], { timeout: 5000 });
  await excluded().catch(async () => {
    await exec('/usr/bin/tmutil', ['addexclusion', root], { timeout: 45_000 }).catch(() => {});
    await excluded();
  });
  return root;
}

class Protocol {
  pending = new Map();
  seq = 0;
  constructor(url) {
    if (!/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+$/.test(url)) throw Error();
    this.ws = new WebSocket(url);
    this.ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id) this.pending.get(m.id)?.(m);
    };
    this.ws.onclose = () => { for (const finish of this.pending.values()) finish({ error: true }); };
  }
  call(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => finish({ error: true }), 8000);
      const finish = m => {
        clearTimeout(timer);
        this.pending.delete(id);
        m.error ? reject(Error(m.error.message || 'CDP')) : resolve(m.result);
      };
      this.pending.set(id, finish);
      this.ws.send(JSON.stringify({ id, sessionId, method, params }));
    });
  }
}

export class Chrome {
  constructor(root, mine, localOnly = false) {
    this.root = root;
    this.mine = mine;
    this.dir = mine ? path.join(root, 'Mine') : fs.mkdtempSync(path.join(root, 'Clean-'));
    this.allowedOrigin = typeof localOnly === 'string' ? address(localOnly).origin : localOnly?.origin ? address(localOnly.origin).origin : null;
    this.localOnly = !!localOnly;
    this.runtime = fs.mkdtempSync(this.localOnly ? path.join(root, 'r-') : '/private/tmp/crew-ab-');
    const bypass = this.allowedOrigin ? new URL(this.allowedOrigin).host : '127.0.0.1';
    this.flags = ['--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-networking',
      '--disable-component-update', '--disable-extensions', '--disable-component-extensions-with-background-pages',
      '--disable-default-apps', '--no-pings', '--disable-features=PasswordManagerOnboarding,PasswordLeakDetection',
      ...(this.localOnly ? ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--proxy-server=http://127.0.0.1:1', `--proxy-bypass-list=${bypass}`, '--disable-quic'] : [])];
  }
  async cli(...args) {
    const env = {
      HOME: this.runtime, PATH: '/usr/bin:/bin', TMPDIR: this.runtime,
      AGENT_BROWSER_SOCKET_DIR: this.runtime, AGENT_BROWSER_NO_VERSION_CHECK: '1',
      AGENT_BROWSER_PROFILE: locked(this.dir), AGENT_BROWSER_EXECUTABLE_PATH: chrome,
      AGENT_BROWSER_IDLE_TIMEOUT_MS: '600000', AGENT_BROWSER_ARGS: this.flags.join('\n'),
    };
    const { stdout } = await exec(binary, ['--session', 'crew', '--json', ...args], {
      env, cwd: this.runtime, timeout: 16000, maxBuffer: 65536,
    });
    const reply = JSON.parse(stdout);
    if (!reply.success) throw Error();
    return reply.data;
  }
  async start() {
    fs.accessSync(chrome, fs.constants.X_OK);
    this.native = null;
    this.heartbeat = Date.now();
    this.sid = null; this.id = null; this.world = null;
    // The daemon normally opens its own dashboard. Switch it off before launching Chrome.
    if (!(await this.cli('stream', 'disable')).disabled) throw Error();
    await this.cli('open', 'about:blank');
    if ((await this.cli('stream', 'status')).enabled !== false) throw Error();
    const { cdpUrl } = await this.cli('get', 'cdp-url');
    this.cdp = new Protocol(cdpUrl);
    await once(this.cdp.ws, 'open', { signal: AbortSignal.timeout(5000) });
    await this.cdp.call('Browser.setDownloadBehavior', { behavior: 'deny' });
    // Chrome opens its own new-tab page beside the blank one. Keep only the blank tab.
    const { targetInfos } = await this.cdp.call('Target.getTargets');
    const pages = targetInfos.filter(t => t.type === 'page');
    const keep = pages.find(t => t.url === 'about:blank') || pages[0];
    for (const t of pages) if (t.targetId !== keep?.targetId) await this.cdp.call('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
    await this.select(keep?.targetId);
  }
  disconnected() { return this.cdp?.ws.readyState !== WebSocket.OPEN; }
  async tabs() {
    const { targetInfos } = await this.cdp.call('Target.getTargets');
    return targetInfos.filter(t => t.type === 'page').map(t => {
      let title = 'New tab';
      try { title = address(t.url).hostname; } catch {}
      return { id: t.targetId, title };
    });
  }
  page(method, params) { return this.cdp.call(method, params, this.sid); }
  async select(id) {
    if (!id || !(await this.tabs()).some(t => t.id === id)) throw Error();
    if (this.sid) await this.cdp.call('Target.detachFromTarget', { sessionId: this.sid }).catch(() => {});
    this.sid = (await this.cdp.call('Target.attachToTarget', { targetId: id, flatten: true })).sessionId;
    this.id = id;
    this.world = null;
    await this.page('Page.bringToFront');
    await this.page('Emulation.setDeviceMetricsOverride', { width: 1120, height: 760, deviceScaleFactor: 1, mobile: false });
  }
  async evaluate(request) {
    // Direct CDP traffic doesn't reset the daemon's independent idle clock.
    if (Date.now() - this.heartbeat > 300_000) {
      if ((await this.cli('stream', 'status')).enabled !== false) throw Error();
      this.heartbeat = Date.now();
    }
    const { frameTree } = await this.page('Page.getFrameTree');
    if (!this.world || this.world.loader !== frameTree.frame.loaderId) {
      const { executionContextId } = await this.page('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'Crew' });
      this.world = { loader: frameTree.frame.loaderId, executionContextId };
    }
    const { result, exceptionDetails } = await this.page('Runtime.evaluate', {
      contextId: this.world.executionContextId, returnByValue: true,
      expression: '(' + inspect.toString() + ')(' + JSON.stringify(request) + ')',
    });
    if (exceptionDetails || !result?.value) { this.world = null; throw Error(); }
    return { ...result.value, document: frameTree.frame.loaderId };
  }
  async frame(clip) {
    const { data } = await this.page('Page.captureScreenshot', {
      format: 'jpeg', quality: 73, captureBeyondViewport: false, ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
    });
    return data;
  }
  async action({ op, value, x, y, dx, dy }) {
    switch (op) {
      case 'open': {
        const url = address(value);
        if (this.allowedOrigin && url.origin !== this.allowedOrigin) throw Error();
        if (this.localOnly && url.hostname !== '127.0.0.1') throw Error();
        const result = await this.page('Page.navigate', { url: url.href });
        if (result.errorText) throw Error();
        return;
      }
      case 'reload': return this.page('Page.reload');
      case 'back': case 'forward': {
        const { currentIndex, entries } = await this.page('Page.getNavigationHistory');
        const entry = entries[currentIndex + (op === 'back' ? -1 : 1)];
        if (!entry) throw Error();
        await this.page('Page.navigateToHistoryEntry', { entryId: entry.id });
        break;
      }
      case 'new': return this.select((await this.cdp.call('Target.createTarget', { url: 'about:blank' })).targetId);
      case 'select': return this.select(value);
      case 'close': {
        const tabs = await this.tabs();
        if (!tabs.some(t => t.id === value)) throw Error();
        if (tabs.length === 1) await this.action({ op: 'new' });
        await this.cdp.call('Target.closeTarget', { targetId: value });
        if (value === this.id) await this.select(tabs.find(t => t.id !== value).id);
        break;
      }
      case 'tap':
        for (const type of ['mousePressed', 'mouseReleased'])
          await this.page('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        break;
      case 'wheel': return this.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: dx, deltaY: dy });
      case 'text': return this.page('Input.insertText', { text: value });
      case 'key':
        for (const type of ['keyDown', 'keyUp']) await this.page('Input.dispatchKeyEvent', {
          type, key: value, windowsVirtualKeyCode: { Enter: 13, Tab: 9, Backspace: 8, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[value],
          ...(type === 'keyDown' && value === 'Enter' ? { text: '\r' } : {}),
        });
        break;
      case 'forget': return this.page('Storage.clearDataForOrigin', { origin: value, storageTypes: 'all' });
      default: throw Error();
    }
  }
  async stop() {
    this.cdp?.ws.close();
    this.cdp = null;
    if (!this.native && fs.existsSync(path.join(this.runtime, 'crew.sock'))) {
      // Never signal a PID read from disk. The daemon has its own idle backstop.
      try { await this.cli('close'); } catch {}
    }
    for (let i = 0; i < 60 && this.inUse(); i++) await delay(100);
    if (this.inUse()) throw Error();
  }
  inUse() {
    return !!fs.lstatSync(path.join(this.dir, 'SingletonLock'), { throwIfNoEntry: false });
  }
  async handoff(origin) {
    if (!this.mine || this.localOnly) throw Error();
    await this.stop();
    // Real keyboard goes straight to an independent Chrome window, with no debugger.
    const child = spawn(chrome, ['--user-data-dir=' + locked(this.dir), ...this.flags, '--new-window', address(origin).origin],
      { cwd: this.runtime, stdio: 'ignore', env: { HOME: this.runtime, TMPDIR: this.runtime, PATH: '/usr/bin:/bin' } });
    await once(child, 'spawn');
    this.native = child;
    await delay(500);
    if (child.exitCode !== null || child.signalCode) throw Error();
  }
  async close(clear = false) {
    if (this.native && this.native.exitCode === null && !this.native.signalCode) this.native.kill('SIGTERM');
    let failure;
    try { await this.stop(); } catch (e) { failure = e; }
    if (failure) throw failure;
    fs.rmSync(this.runtime, { recursive: true, force: true });
    if (!this.mine || clear) fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
