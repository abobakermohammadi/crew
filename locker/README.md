# Locker

Encrypted files for both laptops, kept in a private Telegram channel. A second copy or a cache, never the only copy.

```js
import { createLocker } from './locker/locker.mjs';
const locker = createLocker({ token, chat, indexDir }); // indexDir: a folder inside the synced chief/ folder
const { id } = await locker.put('/path/clip.mp4', { kind: 'video', name: 'clip.mp4' });
await locker.get(id, { to: '/path/copy.mp4' });
locker.list();
await locker.forget(id);
```

## Set up
1. A private channel, with the bot as admin (post and delete). Use the same bot on both laptops.
2. First laptop: `node locker/cli.mjs new-key`. Keep the line it prints somewhere safe.
3. Second laptop: `node locker/cli.mjs import-key` and paste it.

## How it protects
- AES-256-GCM, a new key per file (HKDF), a random nonce per piece. Each piece is bound to its file, place, count and size.
- Names, kinds and sizes are only inside the encrypted index. Telegram sees `piece.bin` files, their sizes and times.
- Secrets are refused by path (.env, key files, ~/.config, browser profiles...) and by content. This is a safety net, not a guarantee.

## If something is lost
- **The key:** everything in the locker is unreadable for good. There is no reset.
- **The channel** (deleted, or the bot removed): the stored copies are gone. Your own files are untouched.
- **The bot** (deleted, or replaced by another bot): the same, because file ids only work for the bot that sent them.
  A new token for the same bot is fine.
- **The index:** the channel alone cannot be read back, because a bot cannot list a channel. Keep the index in git.
- **A laptop:** nothing is lost if the other one has the key and the index. Someone holding the key, the index and the
  bot token can read everything, so revoke the token and start a new locker with a new key.

`forget` removes the entry and deletes the messages, but old index entries stay in git history and Telegram
makes no promise about when deleted data is gone.
