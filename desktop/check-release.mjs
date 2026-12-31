// Proves a server copy before anything points at it (release-server.sh):
// every file parses, every relative import is there, and it starts and answers.
// Everything runs with a throwaway home and config folder on a free port: never the real server.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const copy = path.resolve(process.argv[2] || '');
const fail = (why) => {
  console.error(`server copy refused: ${why}`);
  process.exit(1);
};

// Links (brain, built apps) are not walked into: they are not copies.
const files = fs.readdirSync(copy, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.mjs'))
  .map((e) => path.join(e.parentPath, e.name));
if (!files.some((f) => f.endsWith(path.join('gateway', 'server.mjs')))) fail('there is no gateway/server.mjs');

for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    fail(`${path.relative(copy, file)} does not parse\n${String(e.stderr).slice(0, 600)}`);
  }
  const text = fs.readFileSync(file, 'utf8');
  for (const [, spec] of text.matchAll(/^\s*(?:import|export)\s[^'"\n]*?from\s+['"](\.{1,2}\/[^'"]+)['"]|(?<![\w.])import\(\s*['"](\.{1,2}\/[^'"]+)['"]/gm).map((m) => [m[0], m[1] || m[2]])) {
    if (!fs.existsSync(path.resolve(path.dirname(file), spec))) fail(`${path.relative(copy, file)} imports ${spec}, which is not in the copy`);
  }
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-check-'));
const port = await new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
let said = '';
const server = spawn(process.execPath, [path.join(copy, 'gateway', 'server.mjs')], {
  cwd: temp,
  env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: temp, TMPDIR: os.tmpdir(), CREW_CONFIG_DIR: path.join(temp, 'config'), CREW_PORT: String(port), CREW_METERS: 'off', CREW_CHIEF: 'off' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => (said += d));
server.stderr.on('data', (d) => (said += d));
const end = (why) => {
  server.kill('SIGKILL');
  fs.rmSync(temp, { recursive: true, force: true });
  if (why) fail(`${why}\n${said.slice(-600)}`);
};

const ask = (route) => new Promise((resolve) => {
  const token = fs.readFileSync(path.join(temp, 'config', 'token'), 'utf8').trim();
  const req = https.get({ host: '127.0.0.1', port, path: route, headers: { 'x-crew-token': token }, rejectUnauthorized: false, timeout: 8000 }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(null));
});

let state = null;
for (let i = 0; i < 100 && server.exitCode === null && !state; i++) {
  await new Promise((r) => setTimeout(r, 150));
  if (fs.existsSync(path.join(temp, 'config', 'token'))) state = await ask('/v1/state');
}
if (state?.status !== 200) end(`it did not answer a state request (${state?.status ?? 'nothing'})`);
// These load their parts only when asked: ask once.
for (const route of ['/v1/projects', '/v1/rooms/rules']) {
  const got = await ask(route);
  if (got?.status !== 200) end(`${route} answered ${got?.status ?? 'nothing'}`);
}
end();
console.log(`checked ${files.length} files; it starts and answers`);
