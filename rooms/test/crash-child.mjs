// Run by kill.test.mjs: an engine that gets as far as its workers and then waits to be killed.
import { fakeRunner, start, until, world } from './helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';

const [tmp, repo] = process.argv.slice(2);
const w = world({ after() {} });
fs.rmSync(w.tmp, { recursive: true, force: true });
Object.assign(w, { tmp, repo: w.repo, dir: path.join(tmp, 'state') });
let stuck = false;
const rooms = w.engine(fakeRunner({
  work: (a, good) => (a.member.id === 'w1' ? good(a) : (fs.writeFileSync(path.join(a.cwd, 'half.txt'), 'half\n'), (stuck = true), new Promise(() => {}))),
}), { projects: { get: async () => ({ name: 'repo', path: repo }) } });
const id = await start(rooms);
// Only report once the other worker's answer is on disk too.
await until(async () => stuck && (await rooms.read(id)).tasks.some((t) => t.state === 'checking'));
process.send('stuck');
