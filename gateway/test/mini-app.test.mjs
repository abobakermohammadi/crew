import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mayAllow } from '../../web/asks.mjs';
import { canUseVoice, demoSnapshot, makeRequestId } from '../../web/mini-api.mjs';
import { CREW_BLACK, createTelegramBridge } from '../../web/mini-tg.mjs';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');

test('mini page loads no foreign script or inline code', () => {
  const html = fs.readFileSync(path.join(webDir, 'mini.html'), 'utf8');
  assert.deepEqual([...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)], []);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /<script(?![^>]*src=)[^>]*>\s*\S/i);
});

test('Telegram bridge uses address data and authenticated web events', () => {
  const calls = [], props = new Map();
  let listener, back = 0;
  const parent = { postMessage: (message, origin) => calls.push([JSON.parse(message), origin]) };
  const win = { parent, location: { hash: '#p=place&tgWebAppData=auth_date%3D1%26hash%3Dabc' },
    document: { documentElement: { style: { setProperty: (k, v) => props.set(k, v) } } },
    addEventListener: (_, cb) => { listener = cb; } };
  const bridge = createTelegramBridge(win);
  bridge.init();
  assert.equal(bridge.getInitData(), 'auth_date=1&hash=abc');
  assert.equal(props.get('--page'), CREW_BLACK);
  assert.ok(calls.some(([m, origin]) => m.eventType === 'web_app_ready' && origin === 'https://web.telegram.org'));
  bridge.setBack(true, () => back++);
  listener({ source: parent, origin: 'https://evil.example', data: JSON.stringify({ eventType: 'back_button_pressed' }) });
  assert.equal(back, 0);
  listener({ source: parent, origin: 'https://web.telegram.org', data: JSON.stringify({ eventType: 'back_button_pressed' }) });
  assert.equal(back, 1);
  win.Telegram.WebView.receiveEvent('safe_area_changed', { top: 44 });
  assert.equal(props.get('--safe-top'), '44px');
  win.Telegram.WebView.receiveEvent('content_safe_area_changed', { top: 35, bottom: 12 });
  assert.equal(props.get('--safe-top'), '79px');
  assert.equal(props.get('--safe-bottom'), '12px');
  win.Telegram.WebView.receiveEvent('safe_area_changed', { top: -1 });
  assert.equal(props.get('--safe-top'), '79px');
  bridge.haptic('success');
  assert.ok(calls.some(([m]) => m.eventType === 'web_app_trigger_haptic_feedback' && m.eventData.notification_type === 'success'));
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

test('relay-opened mini app does not advertise the old Tailscale hosting path', () => {
  const mini = fs.readFileSync(path.join(webDir, 'mini.mjs'), 'utf8');
  const views = fs.readFileSync(path.join(webDir, 'mini-views.mjs'), 'utf8');
  assert.match(mini, /api\.mode !== 'relay' && !this\.data\.tailscale/);
  assert.match(views, /app\.api\.mode === 'relay' \? null : div\(/);
  assert.doesNotMatch(mini, /Open this from your Telegram bot over Tailscale Serve/);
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

test('native Telegram receives web events without an SDK', () => {
  const calls = [];
  const win = { location: { hash: '#tgWebAppData=auth_date%3D1%26hash%3Dabc' },
    TelegramWebviewProxy: { postEvent: (name, data) => calls.push([name, JSON.parse(data)]) } };
  const bridge = createTelegramBridge(win);
  bridge.init();
  assert.equal(bridge.getInitData(), 'auth_date=1&hash=abc');
  assert.ok(calls.some(([name]) => name === 'web_app_ready'));
  bridge.setBack(true, () => {});
  assert.ok(calls.some(([name, data]) => name === 'web_app_setup_back_button' && data.is_visible));
});


test('new chat uses the start job and requests Ask me; approvals stay on computer', () => {
  const entry = fs.readFileSync(path.join(webDir, 'mini.mjs'), 'utf8');
  const views = fs.readFileSync(path.join(webDir, 'mini-views.mjs'), 'utf8');
  const start = entry.slice(entry.indexOf('  async startNewChat()'), entry.indexOf('  async sayInRoom('));
  assert.match(start, /mode: 'ask'/);
  assert.match(start, /jobs\?id=/);
  assert.match(start, /start-files/);
  assert.match(views, /What are we building\?/);
  const card = views.slice(views.indexOf('export function requestCard('), views.indexOf('export function homeView('));
  assert.doesNotMatch(card, /a\.plan \? 'Build it' : 'Allow'/);
  assert.match(card, /Allow this on your computer/);
});

test('new chat draft saves while typing and project rows use one state label', () => {
  const entry = fs.readFileSync(path.join(webDir, 'mini.mjs'), 'utf8');
  const views = fs.readFileSync(path.join(webDir, 'mini-views.mjs'), 'utf8');
  const composer = views.slice(views.indexOf('export function newChatView('), views.indexOf('export function roomsView('));
  assert.match(composer, /area\.oninput = \(\) => \{[\s\S]*?nc\.task = area\.value;[\s\S]*?app\.saveNewChat\(\)/);
  assert.match(views, /function sessionState\(a\)/);
  assert.match(views, /a\.project, sessionState\(a\)/);
  assert.match(entry, /saveNewChat\(\) \{[\s\S]*?localStorage\.setItem\('crew-mini-new'/);
});
