// Data & API layer for Crew Telegram Mini App.
// Never puts tokens or initData in URLs. Keeps one requestId per outgoing message across retries.
import { demo } from './demo.mjs';
import {
  VERSION,
  createSession,
  exchangePublic,
  exportDeviceKey,
  isEncryptedFrame,
  isWelcomeMessage,
  newDeviceKey,
  newExchangeKey,
  parsePlaceFragment,
  publicFingerprint,
  randomNonce,
  relayWsUrl,
  signDeviceProof,
  verifyHandshake,
} from './protocol.mjs';

export function makeRequestId() {
  if (globalThis.crypto?.randomUUID) return `tg-${globalThis.crypto.randomUUID()}`;
  return `tg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function canUseVoice(win = globalThis.window) {
  return Boolean(win?.navigator?.mediaDevices?.getUserMedia && typeof win?.MediaRecorder === 'function');
}

export function demoSnapshot() {
  const now = Date.now();
  const base = structuredClone(demo);
  base.state.agents[0].live = { verb: 'Checking offline cache' };
  base.state.agents[0].queued = [
    { id: 'q1', text: 'Also check dark-mode contrast on the saved story header.', at: now - 15000 },
  ];
  base.state.approvals = [
    {
      id: 'req-1',
      agentId: '1',
      project: 'Fieldnotes',
      title: 'Let Claude run this command?',
      detail: 'swift test --filter SharingTests',
      note: 'Runs unit tests in Fieldnotes only. No network access.',
      truncated: false,
      at: now - 40000,
    },
    {
      id: 'req-2',
      agentId: '0',
      project: 'Fieldnotes',
      title: 'Which caching strategy?',
      questions: [
        {
          question: 'How should old saved images be cleaned up?',
          multiSelect: false,
          options: [
            { label: 'Keep last 30 days', description: 'Balanced storage and offline reading.' },
            { label: 'Keep everything', description: 'Best for long trips, uses more disk.' },
            { label: 'Only starred stories', description: 'Smallest footprint.' },
          ],
        },
      ],
      truncated: false,
      at: now - 90000,
    },
    {
      id: 'req-3',
      agentId: '3',
      project: 'Atlas',
      title: 'Let Claude run this command?',
      detail: 'rsync -av --delete dist/ … [cut off]',
      note: 'Output exceeded the gateway limit.',
      truncated: true,
      at: now - 120000,
    },
    {
      id: 'req-4',
      agentId: '3',
      project: 'Atlas',
      title: 'Let Claude run this command?',
      detail: 'git push origin main',
      note: 'Decided on your computer: pushing is risky.',
      truncated: false,
      risky: true,
      riskyReason: 'Potentially destructive or network command',
      at: now - 150000,
    },
  ];
  // Add a helper under agent 0 for indented display
  base.state.agents.push({
    id: 'h1',
    parentId: '0',
    kind: 'codex',
    title: 'Image cache helper',
    project: 'Fieldnotes',
    state: 'working',
    doing: 'Sizing thumbnails',
    machine: 'MacBook',
    tool: 'Codex',
    canSend: false,
    at: now - 60000,
  });
  base.state.devices = [
    { name: 'MacBook', state: 'Connected', note: 'Primary computer' },
    { name: 'Windows PC', state: 'Connected', note: 'Helper connected' },
  ];
  base.chat = [
    ...base.chat,
    {
      role: 'you',
      text: 'Also check the empty state screenshot.\n\nAttached files (open them): /tmp/empty.png',
      at: now - 180000,
    },
    {
      role: 'tool',
      name: 'Bash',
      text: 'swift test --filter OfflineTests',
      status: 'ok',
      output: 'Test Suite OfflineTests passed (12 tests, 0.42s).',
      at: now - 140000,
    },
    {
      role: 'tool',
      name: 'Edit',
      text: 'Library.swift',
      status: 'error',
      diff: '- let keepPhotos = false\n+ let keepPhotos = true\n! Missing import for ImageStore',
      at: now - 100000,
    },
    {
      role: 'agent',
      text: 'I caught a missing import in `Library.swift` and added it. Offline photos now resume cleanly after a dropped signal.',
      at: now - 70000,
    },
  ];
  base.artifacts = [
    { id: 'art1', name: 'Offline-plan.md', kind: 'doc', size: '4 KB' },
    { id: 'art2', name: 'Empty-state.png', kind: 'image', size: '82 KB' },
  ];
  base.plugins = [
    { id: 'github', name: 'GitHub', linked: true, source: 'catalog', summary: 'Pull requests and issues.' },
    { id: 'notion', name: 'Notion', linked: true, failed: true, source: 'catalog', summary: 'Docs and wiki pages.' },
    { id: 'linear', name: 'Linear', linked: false, source: 'catalog', summary: 'Issues and cycles.' },
    { id: 'figma', name: 'Figma', linked: false, source: 'catalog', summary: 'Design files and frames.' },
    { id: 'supabase', name: 'Supabase', linked: false, needsKey: true, keyHint: 'Needs a key on your Mac.', source: 'catalog', summary: 'Database and auth.' },
    { id: 'slack', name: 'Slack', linked: false, summary: 'Suggested by an agent.' },
  ];
  base.struggles = {
    count: 2,
    header: 'This week',
    text: 'Crew notes\n- Safari reload showed an empty state once\n- Voice note waited 4 s before starting',
    lines: [
      { id: 's1', text: 'Safari reload showed an empty state once' },
      { id: 's2', text: 'Voice note waited 4 s before starting' },
    ],
    weekly: { count: 2, show: true, text: '2 notes this week.' },
  };
  base.tailscale = {
    ok: true,
    funnel: false,
    url: 'https://your-computer.example/mini',
    host: 'your-computer.example',
    command: 'tailscale serve --bg --https=443 https+insecure://127.0.0.1:8443',
    error: null,
  };
  base.feed = [
    { id: 'f1', project: 'Fieldnotes', by: 'Opus', title: 'Offline photos ready', text: 'Saved stories keep photos alongside text.', at: now - 3600000 },
    { id: 'f2', project: 'Atlas', by: 'Astra', title: 'Smoother map zoom', text: 'Street-view transition now holds 60 fps.', at: now - 7200000 },
  ];
  base.roomDetail = {
    room: base.rooms[0],
    tasks: [
      { id: 't1', member: 'Opus', title: 'Home sheet layout' },
      { id: 't2', member: 'Sonnet', title: 'Quieter top bar' },
      { id: 't3', member: 'Neon', title: 'Plan graph fold' },
    ],
    cards: [
      { id: 'c1', title: 'Quieter top bar', column: 'now', taskIds: ['t2'] },
      { id: 'c2', title: 'Plan graph fold', column: 'check', taskIds: ['t3'] },
      { id: 'c3', title: 'Accounts view', column: 'next', taskIds: [] },
      { id: 'c4', title: 'A lighter sidebar', column: 'next', taskIds: [] },
      { id: 'c5', title: 'Calmer navigation', column: 'done', taskIds: ['t1'] },
      { id: 'c6', title: 'Export room notes', column: 'parked', taskIds: [] },
    ],
    messages: base.roomMessages.map((m, i) => ({
      ...m,
      id: `rm-${i}`,
      at: now - (base.roomMessages.length - i) * 3000 + 2000,
    })),
    sinceYouLeft: 'Opus moved Quieter top bar to Now and checked 42 tests.',
    plan: {
      rev: '3',
      state: 'ready',
      days: 2,
      nodes: {
        goal: { id: 'goal', kind: 'goal', title: 'Make Crew calm', text: 'Consistent black and cream surfaces across phone and desktop.', state: 'planned', owner: 'Opus', x: 20, y: 150 },
        n1: { id: 'n1', kind: 'screen', title: 'Home dial', text: 'Tick ring with working share and cream sheet underneath.', state: 'works', owner: 'Sonnet', x: 210, y: 40 },
        n2: { id: 'n2', kind: 'service', title: 'Session check', text: 'HMAC initData check exchanged for a 30-min paired-phone session.', state: 'building', owner: 'Astra', x: 210, y: 165 },
        n3: { id: 'n3', kind: 'data', title: 'Room plan', text: 'Nodes, edges, and owner questions kept in the room journal.', state: 'planned', owner: 'Neon', x: 210, y: 290 },
        n4: { id: 'n4', kind: 'risk', title: 'Long approvals', text: 'Never allow truncated or unscrolled approval text.', state: 'building', owner: 'Opus', x: 430, y: 100 },
        n5: { id: 'n5', kind: 'needs-you', title: 'Start in desktop', text: 'Plan edits and Go require your own app on the computer.', state: 'needs-you', owner: 'owner', x: 430, y: 235 },
      },
      edges: {
        e1: { id: 'e1', from: 'goal', to: 'n1', label: 'look' },
        e2: { id: 'e2', from: 'goal', to: 'n2', label: 'auth' },
        e3: { id: 'e3', from: 'goal', to: 'n3', label: 'state' },
        e4: { id: 'e4', from: 'n1', to: 'n4' },
        e5: { id: 'e5', from: 'n2', to: 'n5' },
      },
      questions: {
        q1: { id: 'q1', text: 'Keep room board stacked on narrow phones?', suggest: 'Yes, one column with crew across the top.' },
      },
    },
  };
  base.projectOptions = {
    places: [
      { place: 'mac', ok: true, agents: ['claude', 'codex', 'antigravity'] },
      { place: 'windows', ok: true, agents: ['claude'] },
      { place: 'cloud', ok: false, why: 'Off in mini app', agents: [] },
    ],
  };
  base.logins = {
    accounts: base.accounts.map((a, i) => ({
      id: `acc-${i}`,
      tool: a.tool.toLowerCase(),
      label: a.name,
      signedIn: true,
      source: i === 0 ? 'mac' : '',
      windows: a.windows,
    })),
    pending: [],
    hidden: [],
  };
  return base;
}

const DEVICE_STORE_KEY = 'crew-tg-device-v1';

function defaultDeviceStore() {
  return {
    get() {
      try { return JSON.parse(globalThis.localStorage?.getItem(DEVICE_STORE_KEY) || 'null'); }
      catch { return null; }
    },
    set(value) {
      try { globalThis.localStorage?.setItem(DEVICE_STORE_KEY, JSON.stringify(value)); }
      catch {}
    },
  };
}

async function loadDeviceKey(store) {
  const saved = store.get();
  if (saved?.privateJwk && saved?.publicHex) {
    try {
      const privateKey = await globalThis.crypto.subtle.importKey(
        'jwk',
        saved.privateJwk,
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign'],
      );
      return { privateKey, publicHex: saved.publicHex, pairedPlaces: saved.pairedPlaces || {} };
    } catch {}
  }
  const pair = await newDeviceKey();
  const publicHex = await exportDeviceKey(pair.publicKey);
  const privateJwk = await globalThis.crypto.subtle.exportKey('jwk', pair.privateKey);
  const data = { privateJwk, publicHex, pairedPlaces: {} };
  store.set(data);
  return { privateKey: pair.privateKey, publicHex, pairedPlaces: {} };
}

function savePairedPlace(store, place, paired) {
  const saved = store.get() || {};
  const pairedPlaces = { ...(saved.pairedPlaces || {}) };
  if (paired) pairedPlaces[place] = true;
  else delete pairedPlaces[place];
  store.set({ ...saved, pairedPlaces });
}

/**
 * End-to-end encrypted WebSocket transport through Crew's relay (docs/TELEGRAM.md).
 * Verifies the computer's Ed25519 identity fingerprint (from URL fragment #p=...&k=...)
 * and signature before exchanging initData inside AES-GCM.
 */
export function createRelayTransport({
  relayUrl,
  place,
  fingerprint,
  getInitData,
  deviceStore = defaultDeviceStore(),
  label = 'Telegram phone',
  wsImpl = globalThis.WebSocket,
  onState = () => {},
  allowLoopback = false,
  pingMs = 25_000,
}) {
  let socket = null;
  let session = null;
  let device = null;
  let pairingState = 'connecting'; // connecting | waiting | paired | denied | revoked | offline
  let pairingCode = '';
  let lastErrorText = '';
  let reqSeq = 0;
  let pingTimer = null;
  let closed = false;
  let readyPromise = null;
  let resolveReady = null;
  let rejectReady = null;
  const inflight = new Map();

  const emit = (nextState, extra = {}) => {
    pairingState = nextState;
    if (extra.code !== undefined) pairingCode = extra.code;
    if (extra.error !== undefined) lastErrorText = extra.error;
    onState({ state: pairingState, code: pairingCode, error: lastErrorText });
  };

  const failInflight = (message) => {
    for (const [, p] of inflight) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    inflight.clear();
  };

  const sendRaw = (obj) => {
    if (!socket || socket.readyState !== 1) return false;
    socket.send(JSON.stringify(obj));
    return true;
  };

  const sendSealed = async (payload) => {
    if (!session) throw new Error('Not connected to your computer.');
    const frame = await session.seal(payload);
    if (!sendRaw(frame)) throw new Error('Not connected to your computer.');
  };

  const closeSocket = () => {
    clearInterval(pingTimer);
    pingTimer = null;
    if (socket) {
      try { socket.close(); } catch {}
      socket = null;
    }
    session = null;
  };

  async function startPairFlow({ forcePair = false } = {}) {
    const initData = getInitData?.() || '';
    if (!initData) {
      const err = new Error('Open this from your Telegram bot to sign in.');
      emit('denied', { error: err.message });
      rejectReady?.(err);
      return;
    }
    const pairedBefore = !forcePair && Boolean(device.pairedPlaces?.[place]);
    if (pairedBefore) {
      const deviceSig = await signDeviceProof(device.privateKey, 'resume', session.commitment);
      await sendSealed({ type: 'resume', initData, deviceKey: device.publicHex, deviceSig });
    } else {
      const deviceSig = await signDeviceProof(device.privateKey, 'pair', session.commitment);
      emit('waiting', { code: session.code, error: '' });
      await sendSealed({
        type: 'pair',
        initData,
        commitment: session.commitment,
        deviceKey: device.publicHex,
        deviceSig,
        label,
      });
    }
  }

  async function connect() {
    if (closed) throw new Error('Closed.');
    device = await loadDeviceKey(deviceStore);
    const exchange = await newExchangeKey();
    const phoneKey = await exchangePublic(exchange.publicKey);
    const phoneNonce = randomNonce();
    const wsUrl = relayWsUrl(relayUrl, place, 'phone', { allowLoopback });

    readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });

    const ws = new wsImpl(wsUrl);
    socket = ws;
    emit('connecting', { error: '' });

    ws.addEventListener('open', () => {
      sendRaw({ v: VERSION, type: 'hello', phoneKey, phoneNonce });
    });

    ws.addEventListener('message', async (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data);
      if (raw === 'pong') return;
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object' || msg.v !== VERSION) return;

      if (msg.type === 'error') {
        const text = String(msg.error || 'Your computer is offline.');
        emit('offline', { error: text });
        failInflight(text);
        rejectReady?.(new Error(text));
        return;
      }

      if (isWelcomeMessage(msg) && !session) {
        try {
          const derived = await publicFingerprint(msg.computerIdentity);
          if (derived !== fingerprint || derived !== place) {
            throw new Error('Computer key does not match this bot.');
          }
          const ok = await verifyHandshake(
            {
              identity: msg.computerIdentity,
              computerKey: msg.computerKey,
              computerNonce: msg.computerNonce,
              phoneKey,
              phoneNonce,
            },
            msg.signature,
          );
          if (!ok) throw new Error('Computer signature check failed.');
          session = await createSession({
            role: 'phone',
            privateKey: exchange.privateKey,
            computerIdentity: msg.computerIdentity,
            computerKey: msg.computerKey,
            phoneKey,
            computerNonce: msg.computerNonce,
            phoneNonce,
          });
          clearInterval(pingTimer);
          pingTimer = setInterval(() => {
            if (socket?.readyState === 1) socket.send('ping');
          }, pingMs);
          pingTimer.unref?.();
          await startPairFlow();
        } catch (err) {
          closeSocket();
          emit('denied', { error: err.message || 'Could not verify your computer.' });
          rejectReady?.(err);
        }
        return;
      }

      if (isEncryptedFrame(msg) && session) {
        let inner;
        try {
          inner = await session.open(msg);
        } catch {
          closeSocket();
          emit('offline', { error: 'Encrypted session broke. Open the mini app again.' });
          failInflight('Encrypted session broke.');
          rejectReady?.(new Error('Encrypted session broke.'));
          return;
        }
        if (inner.type === 'pair_state') {
          if (inner.state === 'waiting') {
            emit('waiting', { code: session.code, error: '' });
          } else if (inner.state === 'needs_pair') {
            savePairedPlace(deviceStore, place, false);
            device.pairedPlaces = { ...(device.pairedPlaces || {}) };
            delete device.pairedPlaces[place];
            await startPairFlow({ forcePair: true });
          } else if (inner.state === 'paired') {
            savePairedPlace(deviceStore, place, true);
            device.pairedPlaces = { ...(device.pairedPlaces || {}), [place]: true };
            emit('paired', { code: '', error: '' });
            resolveReady?.({ ok: true, phoneId: inner.phoneId });
          } else if (inner.state === 'revoked') {
            savePairedPlace(deviceStore, place, false);
            device.pairedPlaces = { ...(device.pairedPlaces || {}) };
            delete device.pairedPlaces[place];
            const text = 'This phone was disconnected on your computer.';
            emit('revoked', { code: '', error: text });
            failInflight(text);
            rejectReady?.(new Error(text));
          } else {
            const text = String(inner.error || 'Could not connect.');
            emit('denied', { code: '', error: text });
            rejectReady?.(new Error(text));
          }
          return;
        }
        if (inner.type === 'res' && inner.id) {
          const pending = inflight.get(inner.id);
          if (!pending) return;
          inflight.delete(inner.id);
          clearTimeout(pending.timer);
          if (inner.status >= 200 && inner.status < 300) {
            pending.resolve(inner.body);
          } else {
            const err = new Error(inner.body?.error || `Refused (${inner.status}).`);
            err.status = inner.status;
            pending.reject(err);
          }
        }
      }
    });

    ws.addEventListener('close', () => {
      if (socket === ws) {
        closeSocket();
        if (pairingState === 'paired') emit('offline', { error: 'Disconnected from your computer.' });
        failInflight('Disconnected from your computer.');
      }
    });
    ws.addEventListener('error', () => {
      if (socket === ws) {
        rejectReady?.(new Error('Could not reach Crew relay.'));
      }
    });

    return readyPromise;
  }

  return {
    get state() { return pairingState; },
    get code() { return pairingCode; },
    get error() { return lastErrorText; },
    connect,
    reconnect: connect,
    close() {
      closed = true;
      closeSocket();
      failInflight('Closed.');
    },
    async request(method, path, body) {
      if (pairingState !== 'paired' || !session || !socket || socket.readyState !== 1) {
        throw new Error(lastErrorText || 'Not connected to your computer.');
      }
      const id = `r-${++reqSeq}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          inflight.delete(id);
          reject(new Error('Your computer did not answer in time.'));
        }, 25_000);
        timer.unref?.();
        inflight.set(id, { resolve, reject, timer });
        sendSealed({ type: 'req', id, method, path, ...(body !== undefined ? { body } : {}) }).catch((err) => {
          clearTimeout(timer);
          inflight.delete(id);
          reject(err);
        });
      });
    },
  };
}

export function createMiniApi({ isDemo = false, tg, locationObj = globalThis.location, deviceStore, wsImpl, allowLoopback = false } = {}) {
  const fragment = isDemo ? null : parsePlaceFragment(locationObj?.hash);
  const mode = fragment ? 'relay' : 'direct';
  let sessionToken = '';
  let sample = isDemo ? demoSnapshot() : null;
  let lastError = null;
  let relayTransport = null;
  let pairing = { state: 'idle', code: '', error: '' };
  const pairingListeners = new Set();

  const notifyPairing = (next) => {
    pairing = next;
    for (const cb of pairingListeners) cb(next);
  };

  if (mode === 'relay') {
    relayTransport = createRelayTransport({
      relayUrl: locationObj.origin,
      place: fragment.place,
      fingerprint: fragment.fingerprint,
      getInitData: () => tg?.getInitData?.() || '',
      deviceStore: deviceStore || defaultDeviceStore(),
      wsImpl,
      allowLoopback,
      onState: notifyPairing,
    });
  }

  async function request(method, route, { body, headers = {}, raw = false } = {}) {
    if (isDemo) throw new Error('Demo mode');
    const url = `/v1/${route.replace(/^\/+/, '')}`;
    if (mode === 'relay') {
      if (raw) throw new Error('Audio upload is not available over the relay yet.');
      try {
        const data = await relayTransport.request(method, url, body);
        lastError = null;
        return data;
      } catch (err) {
        lastError = err;
        throw err;
      }
    }
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(sessionToken ? { 'x-crew-tg-session': sessionToken } : {}),
        ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {}
    if (!res.ok) {
      const err = new Error(data?.error || `Could not reach your computer (${res.status}).`);
      err.status = res.status;
      lastError = err;
      throw err;
    }
    lastError = null;
    return data;
  }

  return {
    isDemo,
    mode,
    get pairing() {
      return pairing;
    },
    onPairing(cb) {
      pairingListeners.add(cb);
      return () => pairingListeners.delete(cb);
    },
    get lastError() {
      return lastError;
    },
    get demoData() {
      return sample;
    },
    async signIn() {
      if (isDemo) return { ok: true, demo: true };
      if (mode === 'relay') {
        return relayTransport.connect();
      }
      const initData = tg?.getInitData?.() || '';
      if (initData) {
        const res = await fetch('/v1/telegram/session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ initData }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          const err = new Error(data?.error || 'Could not sign in from Telegram.');
          err.status = res.status;
          throw err;
        }
        sessionToken = data?.session || '';
        return { ok: true, user: data?.user, expiresAt: data?.expiresAt };
      }
      // Reload inside Telegram WebView: try existing HttpOnly cookie session.
      const check = await request('GET', 'state');
      return { ok: true, resumed: Boolean(check) };
    },
    async signOut() {
      if (isDemo) return;
      if (mode === 'relay') {
        relayTransport.close();
        return;
      }
      sessionToken = '';
      await fetch('/v1/telegram/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    },
    get: (route) => request('GET', route),
    post: (route, body) => request('POST', route, { body }),
    postAudio: (route, blob) => request('POST', route, { body: blob, raw: true, headers: { 'Content-Type': blob.type || 'audio/webm' } }),
    async tailscale() {
      if (isDemo) return sample.tailscale;
      if (mode === 'relay') return { ok: false, error: 'Connected through Crew relay.' };
      return request('GET', 'telegram/tailscale');
    },
  };
}
