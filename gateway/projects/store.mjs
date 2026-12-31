// A small private JSON map that survives restarts. Keeps the newest entries.
import fs from 'node:fs';
import path from 'node:path';

export function createStore(file, { max = 100 } = {}) {
  let data;
  const load = () => {
    if (data) return data;
    try {
      data = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8'))));
    } catch {
      data = new Map();
    }
    return data;
  };
  return {
    get: (k) => load().get(k),
    entries: () => [...load()],
    set(k, v) {
      load().set(k, v);
      while (data.size > max) data.delete(data.keys().next().value);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(data)), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    },
  };
}
