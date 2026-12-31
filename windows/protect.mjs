// DPAPI CurrentUser. Only the constant program is in argv. No transcripts or shell interpolation.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { parsePairing, validate } from './config.mjs';

export function dpapi(input, decode = false) {
  if (process.platform !== 'win32') throw Error('Windows is required to unlock Crew.');
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security;
    $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());
    $out=[Security.Cryptography.ProtectedData]::${decode ? 'Unprotect' : 'Protect'}($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);
    [Console]::Out.Write([Convert]::ToBase64String($out))`;
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: Buffer.from(input).toString('base64'),
    windowsHide: true,
    timeout: 15000,
  });
  if (r.status !== 0 || !r.stdout?.length)
    throw Error('Windows could not protect or unlock Crew. Run Install Crew again.');
  return Buffer.from(r.stdout.toString().trim(), 'base64');
}
export function ownerPair(link) {
  try {
    const m = /^crew:\/\/pair\?d=([a-zA-Z0-9_-]+={0,2})$/.exec(link.trim());
    const raw = JSON.parse(Buffer.from(m[1], 'base64url'));
    if (raw.v !== 1) throw Error();
    const c = validate(raw);
    if (c.urls.some((u) => new URL(u).protocol !== 'https:')) throw Error();
    return c;
  } catch {
    throw Error('Paste the private crew:// line from your Mac.');
  }
}
const code = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
/** The one line from "Connect your Windows PC": what the app needs and what the helper needs. */
export function windowsPair(link, options) {
  try {
    const m = /^crew-windows:\/\/pair\?d=([a-zA-Z0-9_-]+={0,2})$/.exec(link.trim());
    const raw = JSON.parse(Buffer.from(m[1], 'base64url'));
    const owner = ownerPair('crew://pair?d=' + m[1]);
    const machine = parsePairing('crew-machine://pair?d=' + code({ urls: raw.urls, token: raw.machine, fp: raw.fp, name: raw.name, viewers: raw.viewers }), options);
    return { owner, machine };
  } catch {
    throw Error('That is not the whole connection line. On your Mac, copy it again.');
  }
}
export function ownerConfig(dir) {
  return validate(JSON.parse(dpapi(fs.readFileSync(path.join(dir, 'app.dat')), true)));
}
