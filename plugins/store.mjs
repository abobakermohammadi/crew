import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { catalog } from './catalog.mjs';
import { address, check, ServiceError } from './http.mjs';
export const agents = ['Claude','Codex','OpenCode','Antigravity'];
const safe = (v,n) => typeof v === 'string' && v.trim() && v.length <= n && !/[\p{Cc}\p{Cf}]/u.test(v);
const safeBlock = (v,n) => typeof v === 'string' && v.trim() && v.length <= n && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
const scope = v => typeof v === 'string' && /^[\w-]{1,128}$/.test(v);
const googleIds = ['gmail', 'drive', 'calendar'];

export function parseGoogleClient(raw) {
  const text = String(raw || '').trim();
  if (!text) return { error: 'Paste the Google OAuth client JSON or Client ID and Secret.' };
  if (/^AIza[0-9A-Za-z_-]+$/.test(text)) {
    return { error: 'That is a Google API key. Gmail, Drive, and Calendar need a Desktop app OAuth client JSON or Client ID and Secret.' };
  }
  if (/^ya29\.[0-9A-Za-z._-]+$/.test(text)) return { kind: 'token', access: text };
  if (text.startsWith('{')) {
    let parsed;
    try { parsed = JSON.parse(text); } catch {
      return { error: 'Could not read that JSON. Click Download JSON on Google’s page and paste the whole file.' };
    }
    if (parsed?.web && !parsed?.installed) {
      return { error: 'That JSON is for a Web application. Choose Desktop app on Google’s setup page and download its JSON.' };
    }
    const info = parsed?.installed || parsed;
    const clientId = typeof info?.client_id === 'string' ? info.client_id.trim() : '';
    const clientSecret = typeof info?.client_secret === 'string' ? info.client_secret.trim() : '';
    if (!clientId || !clientSecret) return { error: 'Missing client_id or client_secret in that Google OAuth JSON.' };
    return { kind: 'oauth', clientId, clientSecret };
  }
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  if (parts.length === 2 && parts[0].includes('.apps.googleusercontent.com') && parts[1].length >= 8) {
    return { kind: 'oauth', clientId: parts[0], clientSecret: parts[1] };
  }
  const merged = /^([^\s]+\.apps\.googleusercontent\.com)([!-~]{8,})$/.exec(text);
  if (merged) return { kind: 'oauth', clientId: merged[1], clientSecret: merged[2] };
  return { error: 'Paste the downloaded Google OAuth client JSON, or Client ID followed by Client Secret.' };
}

export function validateGuideKey(service, raw) {
  const text = String(raw || '').trim();
  if (!text) return { error: 'Paste a key first.' };
  if (service.id === 'github' && /^ssh-/i.test(text)) {
    return { error: 'That is an SSH key. Create a personal access token on GitHub instead.' };
  }
  if (/\s/.test(text)) return { error: 'The key cannot contain spaces or line breaks.' };
  if (service.id === 'slack') {
    if (text.startsWith('xoxb-')) return { error: 'That is a Slack bot token (xoxb-). Slack MCP needs a User OAuth Token (xoxp-).' };
    if (text.startsWith('xapp-')) return { error: 'That is a Slack app token (xapp-). Paste the User OAuth Token (xoxp-).' };
    if (!/^xox[pe]-/.test(text)) return { error: 'Paste a Slack User OAuth Token (starts with xoxp-).' };
  }
  if (service.id === 'render' && !/^[!-~]{10,}$/.test(text)) {
    return { error: 'That does not look like a Render API key.' };
  }
  return { kind: 'token', access: text };
}

export function createStore({ dir, vault, send, open, metadataURL, changed = () => {} }) {
  let service;
  async function load() {
    if (!service) {
      const [client, auth, storage] = await Promise.all([
        import('./client.mjs'), import('./oauth.mjs'), import('./keychain.mjs'),
      ]);
      vault ??= storage.localVault(dir);
      service = { ...client, ...auth };
    }
    return service;
  }
  const file = path.join(dir,'plugins.json');
  const seed = s => ({ ...s, ...(s.oneClick === false && s.keyUrl ? { needsKey: true } : {}) });
  const entries = new Map(catalog.map(s => [s.id, seed(s)]));
  const waiting = new Map(), cache = new Map(), locks = new Map();
  if (fs.existsSync(file)) {
    for (const row of JSON.parse(fs.readFileSync(file))) {
      const base = catalog.find(s => s.id === row.id);
      check(base ? (base.url === row.url || (base.id === 'canva' && row.url === 'https://api.canva.com/connect/v1/mcp'))
        : /^custom-[a-f0-9-]{36}$/.test(row.id) && address(row.url,true).href === row.url);
      entries.set(row.id,{...row,source:base?.source, ...base, ...(base && base.url !== row.url ? { failed:true } : {})});
    }
  }
  const save = () => {
    const tmp = file + '.' + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify([...entries.values()].filter(s => s.linked)), {mode:0o600,flag:'wx'});
    fs.renameSync(tmp,file);
  };
  /** `ctx` only says which chat asked, so the card shows there; nothing is opened or connected. */
  function propose({name,address:url,why},ctx={}) {
    check(entries.size < 48 && safe(name,50) && safe(why,300));
    const normalized = address(url,true).href;
    check(!/bearer\s+|(?:password|token|api[_-]?key|secret)\s*[:=]|[A-Za-z0-9_-]{40,}/i.test([name,why,normalized].join(' ')));
    check(![...entries.values()].some(s => s.url === normalized || s.name.toLowerCase() === name.toLowerCase()));
    const id = 'custom-' + randomUUID();
    entries.set(id,{id,name,url:normalized,summary:why,proposed:Date.now(),...(scope(ctx.chat) ? {chat:ctx.chat} : {})});
    changed('proposal');
    return id;
  }
  /** The owner's own click on a service they already use elsewhere: its catalogue entry, else a new one; then sign-in. */
  async function add({name,url}) {
    const normalized = address(url,true).href;
    let s = [...entries.values()].find(s => s.url === normalized || s.name.toLowerCase() === String(name).toLowerCase() && s.source);
    if (!s) {
      check(entries.size < 48 && safe(name,50));
      s = {id:'custom-' + randomUUID(),name,url:normalized,summary:'Added from your other agents.'};
      entries.set(s.id,s);
    }
    if ((!s.linked || s.failed) && !waiting.has(s.id)) await change({action:'connect',id:s.id});
    return s.id;
  }
  const current = s => entries.get(s.id) === s;
  async function serial(id, fn) {
    const job = (locks.get(id) || Promise.resolve()).catch(() => {}).then(fn);
    locks.set(id,job);
    try { return await job; } finally { if (locks.get(id) === job) locks.delete(id); }
  }
  function cleaned(data, value) {
    const raw = JSON.stringify(value);
    for (const secret of [data.access, data.refresh, data.secret]) if (secret) {
      check(!raw.includes(JSON.stringify(secret).slice(1,-1)) && !raw.includes(encodeURIComponent(secret)));
    }
    return value;
  }
  async function session(s, work, signal) {
    return serial(s.id,async () => {
      check(current(s) && s.linked && !s.failed && !signal?.aborted);
      const { refresh, mcp, Reconnect } = await load();
      try {
        let data;
        try { data = await vault.get(s.id); } catch { throw new Reconnect(); }
        check(data.resource === s.url);
        const renew = async () => {
          try {
            data = await refresh(data,send);
            await vault.put(s.id,data);
          } catch { throw new Reconnect(); }
        };
        if (data.expires && data.expires < Date.now()+30000) await renew();
        let invoked = false;
        const run = () => mcp(s.url,data.access,async rpc => cleaned(data,await work(rpc,() => { invoked = true; })),send,signal);
        try { return await run(); } catch (e) {
          if (!(e instanceof Reconnect) || invoked || !data.refresh) throw e;
          await renew();
          return await run();
        }
      } catch (e) {
        cache.delete(s);
        if (e instanceof Reconnect) { s.failed = true; save(); }
        throw e;
      }
    });
  }
  async function tools(s) {
    const prior = cache.get(s);
    if (prior?.until > Date.now()) return prior.tools;
    try {
      const tools = await session(s,(await load()).listTools);
      cache.set(s,{tools,until:Date.now()+60000});
      return tools;
    } catch { return []; }
  }
  async function call(s, tool, input, signal, permitted) {
    return session(s,async (rpc, invoking) => {
      const fresh = (await service.listTools(rpc)).filter(t => t.name === tool.name);
      check(fresh.length === 1 && JSON.stringify(fresh[0]) === JSON.stringify(tool) && permitted());
      invoking(); // Never replay a call, even if a provider returns 401 after a side effect.
      return rpc('tools/call',{ name:tool.name, arguments:input });
    },signal);
  }
  async function reuseGoogleClient() {
    for (const gid of googleIds) {
      const peer = entries.get(gid);
      if (!peer?.linked || peer.failed) continue;
      try {
        const stored = await vault.get(gid);
        if (stored?.client && stored?.secret) return { clientId: stored.client, clientSecret: stored.secret };
      } catch {}
    }
    return null;
  }
  async function connect(s, credential) {
    check(!waiting.has(s.id));
    const ctl = new AbortController();
    waiting.set(s.id,ctl);
    delete s.error;
    delete s.cancelled;
    delete s.timedOut;
    try {
      const {signIn,mcp,listTools} = await load();
      await vault.ready?.();
      check(!ctl.signal.aborted);
      let data;
      if (credential?.kind === 'token') {
        data = { resource: s.url, access: credential.access };
      } else if (credential?.kind === 'oauth') {
        data = await signIn(s.url, { send, open, metadataURL, clientId: credential.clientId, clientSecret: credential.clientSecret, signal: ctl.signal });
      } else if (credential?.kind === 'reuseGoogle') {
        const reused = await reuseGoogleClient();
        if (!reused) throw new (await load()).NeedsKey();
        data = await signIn(s.url, { send, open, metadataURL, clientId: reused.clientId, clientSecret: reused.clientSecret, signal: ctl.signal });
      } else {
        data = await signIn(s.url, { send, open, metadataURL, signal: ctl.signal });
      }
      const list = cleaned(data,await mcp(s.url,data.access,listTools,send,ctl.signal));
      await serial(s.id,async () => {
        check(current(s) && !ctl.signal.aborted);
        await vault.put(s.id,data);
        const next = { ...s, linked:true, failed:false, needsKey:!!(credential?.kind === 'token' || (s.oneClick === false && s.keyUrl)), cancelled:false, timedOut:false, rooms:[], agents:s.agents || agents };
        delete next.error;
        entries.set(s.id,next);
        cache.delete(s);
        cache.set(next,{tools:list,until:Date.now()+60000});
        save();
        changed('connected',s.id);
      });
    } catch (e) {
      if (ctl.signal.aborted || (service && e instanceof service.Cancelled)) {
        s.cancelled = true;
      } else if (service && e instanceof service.TimedOut) {
        s.timedOut = true;
        s.error = 'Sign-in timed out. Try again.';
      } else if (service && e instanceof service.NeedsKey) {
        s.needsKey = true;
      } else if (e instanceof ServiceError && e.message && !/https?:\/\//i.test(e.message)) {
        s.error = e.message;
      } else {
        const msg = typeof e?.message === 'string' && e.message.trim();
        s.error = msg && msg.length <= 120 && !/https?:|token|secret|bearer/i.test(msg)
          ? msg : 'Could not connect. Check the service and try again.';
      }
    } finally {
      if (waiting.get(s.id) === ctl) waiting.delete(s.id);
    }
  }
  async function change({ action,id,key,project,chat,room,agent,on }) {
    const s = entries.get(id);
    check(s);
    if (action === 'cancel') {
      const ctl = waiting.get(id);
      if (ctl) {
        s.cancelled = true;
        delete s.timedOut;
        delete s.error;
        waiting.delete(id);
        ctl.abort();
      }
      return;
    }
    check(!waiting.has(id));
    if (action === 'connect') {
      if (key !== undefined) {
        check((s.needsKey || s.guide) && safeBlock(key, 16384));
        delete s.cancelled;
        delete s.timedOut;
        delete s.error;
        if (s.guide?.kind === 'googleOAuth') {
          const parsed = parseGoogleClient(key);
          if (parsed.error) { s.error = parsed.error; return; }
          if (parsed.kind === 'oauth') { void connect(s, parsed).catch(() => {}); return; }
          await connect(s, parsed);
          return;
        }
        const checked = validateGuideKey(s, key);
        if (checked.error) { s.error = checked.error; return; }
        await connect(s, checked);
        return;
      }
      if (s.guide?.kind === 'googleOAuth') {
        const hasSibling = googleIds.some(gid => gid !== s.id && entries.get(gid)?.linked && !entries.get(gid)?.failed);
        if (hasSibling) {
          void connect(s, { kind: 'reuseGoogle' }).catch(() => {});
          return;
        }
      }
      if (s.oneClick === false && !(s.cimd && metadataURL)) {
        delete s.cancelled;
        delete s.timedOut;
        if (s.keyUrl || s.guide) { delete s.error; s.needsKey = true; }
        else s.error = s.keyHint || 'Connect this service in Claude or follow its setup guide.';
        return;
      }
      void connect(s).catch(() => {});
      return;
    }
    if (action === 'dismiss' && !s.linked && !s.source) return entries.delete(id);
    check(s.linked);
    if (action === 'disconnect') {
      return serial(id,async () => {
        check(current(s));
        await load();
        await vault.remove(id);
        cache.delete(s);
        const base = catalog.find(item => item.id === id);
        if (base) entries.set(id,seed(base)); else entries.delete(id);
        save();
        changed('disconnect',id);
      });
    }
    const field = { project:'projects', chat:'chats', room:'rooms', agent:'agents' }[action];
    const value = {project,chat,room,agent}[action];
    check(typeof field === 'string' && scope(value) && typeof on === 'boolean' && (field !== 'agents' || agents.includes(value)));
    s[field] = [...new Set([...(s[field] || []).filter(v => v !== value), ...(on ? [value] : [])])];
    save();
    changed('permissions',id);
  }
  return {
    propose, add, tools, call, change,
    connected: ctx => [...entries.values()].filter(s => s.linked && !s.failed && s.agents.includes(ctx.agent)),
    selected: (s,ctx) => s.projects?.includes(ctx.project) || s.chats?.includes(ctx.chat) || ctx.names?.includes(s.id),
    roomAllowed: (s,room) => s.rooms.includes(room),
    view: () => [...entries.values()].map(s => ({...s,waiting:waiting.has(s.id)})),
    close: () => { for (const ctl of waiting.values()) ctl.abort(); },
  };
}
