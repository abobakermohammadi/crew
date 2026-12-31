// One small log with one older copy. It is given event names and error codes only, never message text.
import fs from 'node:fs';
import path from 'node:path';

export function createLog(dir, max = 100_000) {
  const file = path.join(dir, 'helper.log');
  return (line) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > max) fs.renameSync(file, `${file}.old`);
      fs.appendFileSync(file, `${new Date().toISOString()} ${String(line).replace(/[\r\n]+/g, ' ').slice(0, 200)}\n`);
    } catch {}
    if (process.stdout.isTTY) console.log(line);
  };
}


// Only fixed startup events belong here. Never include URLs, paths, child output or exceptions.
export function startupLog(dir) {
  const file = path.join(dir, 'crew.log');
  return (event) => {
    const line = new Date().toISOString() + ' +' + Math.round(process.uptime() * 1000) + 'ms ' + event + '\n';
    try {
      const size = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
      fs.writeFileSync(file, line, { flag: size + Buffer.byteLength(line) > 200000 ? 'w' : 'a' });
    } catch {}
  };
}
