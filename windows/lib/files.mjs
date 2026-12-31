// Cheap reading of agent transcripts: stat first, read only head and tail, remember by mtime+size.
import fs from 'node:fs';

export const stat = (file) => {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
};
export const list = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

function slice(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, length, start));
  } finally {
    fs.closeSync(fd);
  }
}
function parse(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {} // a half line at either end
  }
  return out;
}
export const head = (file, bytes) => {
  try {
    return parse(slice(file, 0, bytes));
  } catch {
    return [];
  }
};
export const tail = (file, size, bytes) => {
  try {
    return parse(slice(file, Math.max(0, size - bytes), Math.min(size, bytes)));
  } catch {
    return [];
  }
};

export function createCache(max = 1000) {
  const map = new Map(); // path -> {stamp, value}
  return (file, st, make) => {
    const stamp = `${st.mtimeMs}:${st.size}`;
    const hit = map.get(file);
    if (hit?.stamp === stamp) return hit.value;
    const value = make();
    map.delete(file);
    map.set(file, { stamp, value });
    if (map.size > max) map.delete(map.keys().next().value);
    return value;
  };
}
