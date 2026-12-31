#!/usr/bin/env node
// Key setup only. The bot token is never typed here.
//   node locker/cli.mjs new-key      on the first laptop: makes the key and shows it once
//   node locker/cli.mjs import-key   on the second: paste it (read from input, not from the command line)
//   node locker/cli.mjs fingerprint  the same on both laptops means the same key
import readline from 'node:readline/promises';
import { createKey, defaultKeyFile, fingerprint, importKey, loadKey } from './key.mjs';

const [command] = process.argv.slice(2);
try {
  if (command === 'new-key') {
    const text = createKey();
    console.log(`Saved to ${defaultKeyFile()}\nShown once, for your other laptop and your password manager. Do not send it over Telegram:\n\n${text}\n`);
  } else if (command === 'import-key') {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const text = await rl.question('Paste the key line: ');
    rl.close();
    console.log(`Saved. Fingerprint ${importKey(text)}`);
  } else if (command === 'fingerprint') console.log(fingerprint(loadKey()));
  else console.log('usage: node locker/cli.mjs new-key | import-key | fingerprint');
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
