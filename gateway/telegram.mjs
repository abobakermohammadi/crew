// Alfred in Telegram: everybody's own bot (docs/TELEGRAM.md). Paste the code, press Start, "Is that you?", done.
// The token never leaves this file except to api.telegram.org and to Alfred's chat bridge in this same process.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const QRCode = require('./vendor/qrcode-terminal/vendor/QRCode');
import { Failure } from './errors.mjs';

const CODE_FOR = 10 * 60_000;
const TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/;
const hash = (text) => crypto.createHash('sha256').update(String(text)).digest();
const clean = (name) => String(name || '').replace(/[\p{C}<>]/gu, '').trim().slice(0, 40);

export const COMMANDS = [
  { command: 'chats', description: 'See who is working' },
  { command: 'working', description: 'Who is working right now' },
  { command: 'brief', description: 'What did I miss?' },
  { command: 'usage', description: 'How much is left' },
  { command: 'stop', description: 'Stop your answer' },
  { command: 'help', description: 'What you can ask me' },
];
export const ABOUT = 'Hi, I am Alfred. I look after your AI agents on your computer. Ask me what is going on, and I tell you in plain words. I work while your computer is on.';
export const ABOUT_SHORT = 'I look after your AI agents, on your own computer. Made with Crew.';

/**
 * `vault`: get, put, remove of the one token. `use(bot | null)` hands Alfred's chat {token, ownerChatId}.
 * `picture`: the file of Alfred's picture.
 */
export function createTelegramSetup({ dir, vault, use, picture, relay = null, fetchImpl = fetch, now = Date.now, pause = (ms) => new Promise((r) => setTimeout(r, ms).unref?.()) }) {
  const file = path.join(dir, 'telegram.json');
  let saved = null; // {username, name, ownerId, ownerName}: nothing secret
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  let token = null, bot = null, code = null, codeHash = null, codeUntil = 0, person = null, look = saved?.look || null, trouble = '', listening = null, changing = false;

  const write = () => {
    const next = file + '.new';
    fs.writeFileSync(next, JSON.stringify(saved), { mode: 0o600 });
    fs.renameSync(next, file);
  };

  async function call(method, body = {}, { signal, key = token, form } = {}) {
    let res, data;
    try {
      res = await fetchImpl(`https://api.telegram.org/bot${key}/${method}`, {
        method: 'POST', signal: signal || AbortSignal.timeout(20_000),
        ...(form ? { body: form } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      data = await res.json();
    } catch {
      // The address holds the token, so the real error is never passed on.
      throw Object.assign(new Error('Telegram did not answer. Is this computer online?'), { offline: true });
    }
    if (!data?.ok) throw Object.assign(new Error('Telegram said no.'), { code: data?.error_code || res.status, wait: data?.parameters?.retry_after });
    return data.result;
  }

  function stopListening() {
    listening?.abort();
    listening = null;
  }

  function newCode() {
    stopListening();
    code = crypto.randomBytes(16).toString('base64url');
    codeHash = hash(code);
    codeUntil = now() + CODE_FOR;
    person = null;
    trouble = '';
    const mine = (listening = new AbortController());
    listen(mine).catch(() => {});
  }

  /** Waits for /start with the code. Everything else, from everybody, gets no answer. */
  async function listen(mine) {
    let offset = 0;
    while (!mine.signal.aborted && now() < codeUntil) {
      let updates;
      try {
        updates = await call('getUpdates', { offset, timeout: 20, allowed_updates: ['message'] }, { signal: AbortSignal.any([mine.signal, AbortSignal.timeout(40_000)]) });
        trouble = '';
      } catch (e) {
        if (mine.signal.aborted) return;
        trouble = e.code === 409 ? 'This bot is already used somewhere else. Make a new one for Crew.' : e.code === 401 ? 'Telegram does not know this code any more. Paste the new one.' : e.offline ? e.message : '';
        await pause(3000);
        continue;
      }
      for (const u of updates) {
        offset = u.update_id + 1;
        const m = u.message, given = /^\/start ([A-Za-z0-9_-]{10,64})$/.exec(m?.text || '')?.[1];
        if (!given || m.chat?.type !== 'private' || m.from?.is_bot || m.from?.id !== m.chat.id) continue;
        if (!codeHash || now() >= codeUntil || !crypto.timingSafeEqual(hash(given), codeHash)) continue;
        code = codeHash = null; // works once
        person = { id: m.from.id, name: clean(m.from.first_name) || 'Someone' };
        // Tells Telegram these are read, so Alfred does not get them again.
        await call('getUpdates', { offset, timeout: 0, limit: 1 }).catch(() => {});
        if (listening === mine) listening = null;
        return;
      }
    }
  }

  /** Picture, name, words, commands. A bot that has its own already keeps them. Nothing here can stop the setup. */
  async function dress({ all = false, appearance = true } = {}) {
    look = { state: 'working' };
    let failed = false;
    const step = async (fn) => {
      try {
        await fn();
      } catch (e) {
        if (e.wait && e.wait <= 20) {
          await pause(e.wait * 1000);
          try {
            return void (await fn());
          } catch {}
        }
        failed = true;
      }
    };
    // If Telegram cannot tell us what is already there, leave the bot's appearance alone.
    let own = true;
    if (appearance) await step(async () => {
      const [about, photos] = [await call('getMyDescription'), await call('getUserProfilePhotos', { user_id: bot?.id || saved.botId, limit: 1 })];
      own = (!!about.description && about.description !== ABOUT) || photos.total_count > 0;
    });
    if (appearance && (!own || all)) {
      await step(() => call('setMyName', { name: 'Alfred' }));
      await step(() => call('setMyDescription', { description: ABOUT }));
      await step(() => call('setMyShortDescription', { short_description: ABOUT_SHORT }));
      if (!picture || !fs.existsSync(picture)) failed = true;
      else
        await step(() => {
          const form = new FormData();
          form.set('photo', JSON.stringify({ type: 'static', photo: 'attach://alfred' }));
          form.set('alfred', new Blob([fs.readFileSync(picture)], { type: 'image/jpeg' }), 'alfred.jpg');
          return call('setMyProfilePhoto', {}, { form });
        });
    }
    await step(() => call('setMyCommands', { commands: COMMANDS }));
    look = { state: failed ? 'failed' : !appearance ? 'off' : own && !all ? 'own' : 'done' };
    if (saved) (saved.look = look), write();
  }

  const matrix = (link) => {
    const qr = new QRCode(-1, 1);
    qr.addData(link);
    qr.make();
    return qr.modules.map((row) => row.map((cell) => cell ? '1' : '0').join(''));
  };

  async function syncMenuButton() {
    if (!relay || !saved?.ownerId || !token) return;
    const url = relay.menuUrl?.();
    const menu_button = url ? { type: 'web_app', text: 'Open', web_app: { url } } : { type: 'default' };
    await call('setChatMenuButton', { chat_id: saved.ownerId, menu_button }).catch(() => {});
  }

  const view = () => {
    const step = saved?.ownerId ? 'done' : person ? 'confirm' : token ? 'start' : 'token';
    const link = step === 'start' && code && now() < codeUntil ? `https://t.me/${bot.username}?start=${code}` : null;
    return {
      step,
      ...(bot || saved ? { username: bot?.username || saved.username } : {}),
      ...(step === 'start' ? { link, ...(link ? { qr: matrix(link) } : {}), until: codeUntil } : {}),
      ...(step === 'confirm' ? { person: person.name } : {}),
      ...(step === 'done' ? { person: saved.ownerName } : {}),
      ...(look ? { look: look.state } : {}),
      ...(trouble ? { trouble } : {}),
      ...(relay ? { miniApp: relay.status() } : {}),
    };
  };

  const steps = {
    async token(b) {
      const given = String(b.token || '').trim();
      if (saved?.ownerId) throw new Failure(409, 'Alfred is connected already. Disconnect first.');
      if (!TOKEN.test(given)) throw new Failure(400, 'That is not the whole code. It looks like 123456789:ABC… Copy it again from BotFather.');
      let me, hook;
      try {
        me = await call('getMe', {}, { key: given });
        hook = await call('getWebhookInfo', {}, { key: given });
      } catch (e) {
        throw new Failure(e.offline ? 503 : 400, e.offline ? e.message : 'Telegram does not know this code. Copy it again from BotFather.');
      }
      if (hook?.url) throw new Failure(409, 'This bot already works for another app. Make a new one for Crew.');
      try {
        await vault.put(given);
      } catch {
        throw new Failure(500, 'This computer could not keep the code safely. Try again.');
      }
      token = given;
      bot = { id: me.id, username: String(me.username).replace(/[^A-Za-z0-9_]/g, '') };
      newCode();
      dress({ appearance: b.look !== false }).catch(() => {});
    },
    async again() {
      if (!token || saved?.ownerId) throw new Failure(409, 'Paste the code first.');
      newCode();
    },
    async no() {
      if (!person) throw new Failure(409, 'Nobody is waiting.');
      newCode();
    },
    async yes(b) {
      if (!person) throw new Failure(409, 'Open your bot and press Start first.');
      saved = { username: bot.username, botId: bot.id, ownerId: person.id, ownerName: person.name, ...(look?.state !== 'working' ? { look } : {}) };
      person = null;
      write();
      await use({ token, ownerChatId: saved.ownerId });
      if (relay) {
        // An omitted choice is off; the setup page presents this choice before linking.
        try {
          await relay.setConfig({ enabled: b.enabled === true });
          await relay.start();
          await syncMenuButton();
        } catch {
          relay.stop();
        }
      }
      call('sendMessage', { chat_id: saved.ownerId, text: `Hi ${saved.ownerName}, I am Alfred. This is the same chat as in Crew on your computer. Ask me what is going on, or try /working.` }).catch(() => {});
    },
    async look() {
      if (!token) throw new Failure(409, 'Paste the code first.');
      if (look?.state !== 'working') dress({ all: true }).catch(() => {});
    },
    async mini(b) {
      if (!relay) throw new Failure(404, 'The mini app is not available here.');
      try {
        await relay.setConfig({
          ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
          ...(typeof b.relayUrl === 'string' ? { relayUrl: b.relayUrl } : {}),
        });
      } catch (e) {
        throw new Failure(400, e.message || 'Could not update the mini app.');
      }
      await syncMenuButton();
    },
    async pair_yes(b) {
      if (!relay) throw new Failure(404, 'The mini app is not available here.');
      try { await relay.confirm(String(b.id || '')); }
      catch (e) { throw new Failure(409, e.message || 'Could not connect that phone.'); }
    },
    async pair_no(b) {
      if (!relay) throw new Failure(404, 'The mini app is not available here.');
      try { await relay.deny(String(b.id || '')); }
      catch (e) { throw new Failure(409, e.message || 'Could not decline that phone.'); }
    },
    async disconnect_phone(b) {
      if (!relay) throw new Failure(404, 'The mini app is not available here.');
      await relay.disconnectPhone(String(b.id || ''));
    },
    async disconnect_all() {
      if (!relay) throw new Failure(404, 'The mini app is not available here.');
      await relay.disconnectAll();
    },
    async disconnect() {
      stopListening();
      if (relay) {
        await call('setChatMenuButton', { chat_id: saved?.ownerId, menu_button: { type: 'default' } }).catch(() => {});
        await relay.forget().catch(() => {});
      }
      await use(null);
      await vault.remove().catch(() => {});
      fs.rmSync(file, { force: true });
      saved = token = bot = code = codeHash = person = look = null;
      trouble = '';
    },
  };

  return {
    view,
    async change(body) {
      const step = Object.hasOwn(steps, body?.do) ? steps[body.do] : null;
      if (!step) throw new Failure(400, 'Crew does not know that step.');
      if (changing) throw new Failure(409, 'One moment, still working on the last step.');
      changing = true;
      try {
        await step(body);
      } finally {
        changing = false;
      }
      return view();
    },
    /** After a restart: the linked bot goes on by itself. */
    async start() {
      if (!saved?.ownerId) return false;
      token = await vault.get().catch(() => null);
      if (!token) {
        trouble = 'Crew could not read the code of your bot. Disconnect and connect it again.';
        return false;
      }
      await use({ token, ownerChatId: saved.ownerId });
      if (relay) {
        await relay.start().catch(() => {});
        await syncMenuButton();
      }
      return true;
    },
    linked: () => !!saved?.ownerId,
    /** For the mini app's session check, inside this process only. */
    secret: () => (saved?.ownerId && token ? { token, ownerId: saved.ownerId } : null),
    close: stopListening,
  };
}
