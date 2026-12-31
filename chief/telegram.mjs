// Long-poll Telegram client. Off until chief.json has its own bot token and the owner's chat id.
// (Telegram allows one listener per bot: never reuse the brain bot's token.)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cut } from './util.mjs';

const MAX_FILE = 20 * 1024 * 1024; // Telegram's own limit for bots

const LEASE = 6 * 60_000;

/** `lease`: from sync, when two laptops share the bot: only the holder listens. */
export function createTelegram({ config, chief, lease, fetchImpl = fetch, now = Date.now, pause }) {
  if (!config.telegram) return null;
  const { token, ownerChatId } = config.telegram;
  const owner = String(ownerChatId);
  let offset = 0, stopped = false, controller = null, held = !lease, renewAt = 0;
  const sleep = pause || ((ms) => new Promise((r) => setTimeout(r, ms).unref()));
  async function holding() {
    if (!lease || now() < renewAt) return held;
    // If the shared repo cannot be reached, listen anyway: Telegram itself refuses a second listener (409).
    held = await lease('telegram', LEASE).catch(() => true);
    renewAt = now() + (held ? LEASE / 2 : 60_000);
    return held;
  }
  // The token is part of the address, so errors from here are never logged with it.
  const call = async (method, body, signal) => {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    const data = await res.json();
    if (!data.ok) throw Object.assign(new Error(`Telegram ${method} failed (${data.error_code || res.status}).`), { code: data.error_code });
    return data.result;
  };

  const send = ({ text, actions }) => call('sendMessage', {
    chat_id: owner,
    text: cut(text, 4000),
    ...(actions?.length ? { reply_markup: { inline_keyboard: actions.map((a) => [{ text: a.label, callback_data: a.id }]) } } : {}),
  });

  /** A file or picture, to the owner's chat and nowhere else. What may go is decided in files.mjs. */
  async function sendFile({ file, name, photo }) {
    const form = new FormData();
    form.set('chat_id', owner);
    form.set(photo ? 'photo' : 'document', new Blob([fs.readFileSync(file)]), name);
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${photo ? 'sendPhoto' : 'sendDocument'}`, { method: 'POST', body: form });
    const data = await res.json();
    if (!data.ok) throw new Error('Telegram did not take that file.');
  }

  async function fileOf(media) {
    if (media.file_size > MAX_FILE) throw new Error('That file is over 20 MB, Telegram will not give it to me.');
    const info = await call('getFile', { file_id: media.file_id });
    const res = await fetchImpl(`https://api.telegram.org/file/bot${token}/${info.file_path}`);
    const data = Buffer.from(await res.arrayBuffer());
    if (!res.ok || data.length > MAX_FILE) throw new Error('I could not get that file.');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-tg-'));
    const file = path.join(dir, `item${path.extname(info.file_path).replace(/[^.a-z0-9]/gi, '')}`);
    fs.writeFileSync(file, data);
    return { file, clean: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  async function handle(update) {
    const q = update.callback_query;
    const msg = update.message || q?.message;
    const from = q?.from || msg?.from;
    // Only the owner, only in their private chat. The locker's channel is ignored here.
    if (!msg || String(from?.id) !== owner || String(msg.chat?.id) !== owner) return;
    if (q) {
      await call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
      return chief.actions.run(q.data, { via: 'telegram' });
    }
    const forwarded = !!(msg.forward_origin || msg.forward_date || msg.forward_from || msg.via_bot || msg.external_reply);
    const media = msg.video || msg.video_note || msg.voice || msg.audio || msg.photo?.at(-1) || (/^(video|audio|image)\//.test(msg.document?.mime_type) ? msg.document : null);
    if (media) {
      const type = msg.photo || /^image/.test(media.mime_type) ? 'image' : msg.voice || msg.audio || /^audio/.test(media.mime_type) ? 'audio' : 'video';
      const got = await fileOf(media);
      try {
        await chief.media({ file: got.file, type, text: msg.caption, forwarded, voice: !!msg.voice, via: 'telegram' });
        await chief.idle();
      } finally {
        got.clean();
      }
      return;
    }
    if (msg.text) await chief.send({ text: msg.text, requestId: `tg-${update.update_id}-${msg.message_id}`, forwarded, via: 'telegram' });
  }

  async function poll() {
    controller = new AbortController();
    const updates = await call('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }, controller.signal);
    for (const u of updates) {
      offset = u.update_id + 1;
      await handle(u).catch((e) => send({ text: cut(e.message.split(token).join(''), 200) }).catch(() => {}));
    }
  }

  return {
    send,
    sendFile,
    poll,
    handle,
    holding: () => held,
    async start() {
      let wait = 1000;
      while (!stopped) {
        try {
          if (!(await holding())) {
            await sleep(30_000);
            continue;
          }
          await poll();
          wait = 1000;
        } catch (e) {
          if (stopped) break;
          // 409: the other laptop is listening.
          await sleep(e.code === 409 ? 60_000 : (wait = Math.min(wait * 2, 60_000)));
        }
      }
    },
    stop() {
      stopped = true;
      controller?.abort();
    },
  };
}
