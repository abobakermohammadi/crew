// Starts the server as a PC would have it (no Mac tools on the PATH) and asks for its pages. Example folders only.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-alone-'));
const config = path.join(home, 'server');
const fake = process.argv[2] ? ['--import', process.argv[2]] : [];
const child = spawn(process.execPath, [...fake, path.join(import.meta.dirname, '../../gateway/server.mjs')], {
  env: { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'), CREW_CONFIG_DIR: config, CREW_PORT: '0', CREW_HOST: '127.0.0.1', CREW_METERS: 'off', PATH: '', SystemRoot: process.env.SystemRoot || '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let said = '';
child.stderr.on('data', (d) => (said += d));
const port = await new Promise((resolve, reject) => {
  child.stdout.on('data', (d) => ((said += d), /on port (\d+)/.test(said) && resolve(/on port (\d+)/.exec(said)[1])));
  child.on('exit', () => reject(new Error(said)));
  setTimeout(() => reject(new Error('no start: ' + said)), 20000).unref();
});
const token = fs.readFileSync(path.join(config, 'token'), 'utf8').trim();
const ca = fs.readFileSync(path.join(config, 'cert.pem'));
const get = (route) => new Promise((resolve, reject) => https.get({ host: '127.0.0.1', port, path: route, ca, agent: false, headers: { 'X-Crew-Token': token } }, (res) => {
  let body = '';
  res.on('data', (d) => (body += d));
  res.on('end', () => resolve([res.statusCode, body.slice(0, 140)]));
}).on('error', reject));
for (const r of ['state', 'projects', 'harnesses', 'logins', 'limits', 'health', 'rooms', 'plugins', 'stats', 'search?q=ab', 'chat?agent=chief&limit=5', 'chief/memory', 'logins/adopt']) console.log(r, ...(await get('/v1/' + r).catch((e) => ['ERR', e.message])));
if (said.includes('crew:')) console.log('--- said ---\n' + said.slice(said.indexOf('\n') + 1).slice(-1500));
child.kill();
fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
