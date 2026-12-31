import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mayAllow } from '../../web/asks.mjs';
import { canUseVoice, demoSnapshot, makeRequestId } from '../../web/mini-api.mjs';
import { CREW_BLACK, createTelegramBridge } from '../../web/mini-tg.mjs';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');

test('mini.html loads only telegram.org externally and has no inline script or style', () => {
  const html = fs.readFileSync(path.join(webDir, 'mini.html'), 'utf8');
  assert.match(html, /src="https:\/\/telegram\.org\/js\/telegram-web-app\.js"/);
  const externalUrls = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(externalUrls, ['https://telegram.org/js/telegram-web-app.js']);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /<script(?![^>]*src=)[^>]*>\s*\S/i);
});

test('Telegram bridge keeps Crew black theme, wires back button and haptics', () => {
  const calls = [];
  let backCb;
  let themeCb;
  const props = new Map();
  const fakeWin = {
    document: {
      documentElement: {
        style: {
          backgroundColor: '',
          setProperty: (k, v) => props.set(k, v),
        },
      },
    },
    Telegram: {
      WebApp: {
        initData: 'auth_date=1700000000&hash=abc',
        safeAreaInset: { top: 44, bottom: 34 },
        ready: () => calls.push('ready'),
        expand: () => calls.push('expand'),
        setHeaderColor: (c) => calls.push(['header', c]),
        setBackgroundColor: (c) => calls.push(['bg', c]),
        setBottomBarColor: (c) => calls.push(['bar', c]),
        onEvent: (ev, cb) => {
          if (ev === 'themeChanged') themeCb = cb;
        },
        BackButton: {
          show: () => calls.push('back:show'),
          hide: () => calls.push('back:hide'),
          onClick: (cb) => (backCb = cb),
        },
        HapticFeedback: {
          impactOccurred: (w) => calls.push(['impact', w]),
          notificationOccurred: (k) => calls.push(['notify', k]),
          selectionChanged: () => calls.push('select'),
        },
      },
    },
  };
  const bridge = createTelegramBridge(fakeWin);
  bridge.init();
  assert.equal(bridge.getInitData(), 'auth_date=1700000000&hash=abc');
  assert.ok(calls.includes('ready'));
  assert.ok(calls.includes('expand'));
  assert.deepEqual(calls.find((c) => Array.isArray(c) && c[0] === 'header'), ['header', CREW_BLACK]);
  assert.deepEqual(calls.find((c) => Array.isArray(c) && c[0] === 'bg'), ['bg', CREW_BLACK]);
  assert.equal(props.get('--safe-top'), '44px');
  assert.equal(props.get('--safe-bottom'), '34px');

  // Theme stays black even after Telegram sends themeChanged
  props.set('--page', '#ffffff');
  themeCb();
  assert.equal(props.get('--page'), CREW_BLACK);

  let popped = 0;
  bridge.setBack(true, () => popped++);
  backCb();
  assert.equal(popped, 1);
  assert.ok(calls.includes('back:show'));

  bridge.haptic('success');
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'notify' && c[1] === 'success'));
});

test('Safety rule blocks truncated, empty, and bidi/zero-width approvals', () => {
  assert.equal(mayAllow({ truncated: false, detail: 'swift test' }), true);
  assert.equal(mayAllow({ truncated: true, detail: 'swift test' }), false);
  assert.equal(mayAllow({ truncated: false, detail: '' }), false);
  assert.equal(mayAllow({ truncated: false, detail: 'rm -rf\u202e /tmp' }), false);
  assert.equal(mayAllow({ truncated: false, detail: 'echo\u200b hi' }), false);
});

test('every mini app page view includes loading, error, and Try again wiring', () => {
  const src = fs.readFileSync(path.join(webDir, 'mini-views.mjs'), 'utf8');
  assert.match(src, /Asking your computer…/);
  assert.match(src, /Try again/);
  for (const fn of [
    'homeView',
    'chatsView',
    'requestsView',
    'chatView',
    'newChatView',
    'roomsView',
    'roomView',
    'everythingView',
    'usageView',
    'connectorsView',
    'strugglesView',
    'computerView',
    'settingsView',
  ]) {
    const start = src.indexOf(`export function ${fn}(`);
    assert.ok(start >= 0, `Missing ${fn}`);
    const next = src.indexOf('\nexport function ', start + 1);
    const body = src.slice(start, next > 0 ? next : src.length);
    assert.match(body, /pageStateView\(/, `${fn} must render pageStateView for loading/error/Try again`);
    assert.match(body, /onRetry/, `${fn} must pass onRetry for Try again`);
  }
});

test('demo snapshot has safe/unsafe requests, plan canvas, connectors, and voice helper works', () => {
  const d = demoSnapshot();
  assert.equal(d.state.approvals.some((a) => a.truncated === false && !a.questions), true);
  assert.equal(d.state.approvals.some((a) => a.truncated === true), true);
  assert.equal(d.state.approvals.some((a) => Array.isArray(a.questions)), true);
  assert.ok(Object.keys(d.roomDetail.plan.nodes).length >= 5);
  assert.ok(d.plugins.length >= 4);
  assert.equal(canUseVoice({}), false);
  assert.equal(canUseVoice({ navigator: { mediaDevices: { getUserMedia: () => {} } }, MediaRecorder: function () {} }), true);
  assert.match(makeRequestId(), /^tg-/);
});

test('server.mjs: a request handed over by a proxy never counts as the app on this computer', async () => {
  const { default: fs } = await import('node:fs');
  const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const auth = src.slice(src.indexOf('const authorize = (req) => {'), src.indexOf('return (check(req), true);'));
  assert.match(auth, /if \(isProxiedRequest\(req\)\) throw new Failure\(403/);
});
