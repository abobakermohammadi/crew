// Where the bot's token lives: the Mac's Keychain, or on Windows a file only this Windows user can unlock (DPAPI).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PROGRAM = (verb) => `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security;
$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());
$o=[Security.Cryptography.ProtectedData]::${verb}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);
[Console]::Out.Write([Convert]::ToBase64String($o))`;

/** The value goes through stdin, never into the command line. */
function dpapi(verb, bytes) {
  return new Promise((resolve, reject) => {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', PROGRAM(verb)], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 30_000 });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => reject(new Error('Windows could not protect the code.')));
    child.on('close', (code) => (code === 0 && out.trim() ? resolve(Buffer.from(out.trim(), 'base64')) : reject(new Error('Windows could not protect the code.'))));
    child.stdin.on('error', () => {});
    child.stdin.end(bytes.toString('base64'));
  });
}

export function telegramVault(dir, { platform = process.platform, protect = dpapi } = {}) {
  if (platform === 'win32') {
    const file = path.join(dir, 'telegram.dat');
    return {
      get: async () => (fs.existsSync(file) ? (await protect('Unprotect', fs.readFileSync(file))).toString('utf8') : null),
      put: async (value) => fs.writeFileSync(file, await protect('Protect', Buffer.from(value)), { mode: 0o600 }),
      remove: async () => fs.rmSync(file, { force: true }),
    };
  }
  let made;
  const chain = async () => (made ??= (await import('../plugins/keychain.mjs')).localVault(dir));
  const ID = 'telegram-bot';
  return {
    get: async () => (await (await chain()).get(ID))?.token || null,
    put: async (value) => (await chain()).put(ID, { token: value }),
    remove: async () => (await chain()).remove(ID),
  };
}
