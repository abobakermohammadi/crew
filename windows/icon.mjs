// Build-time only. Rasterise the supplied vector at each native icon size.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const shell = path.join(
  os.homedir(),
  'Library/Caches/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-mac-arm64/chrome-headless-shell',
);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-icon-'));
try {
  const svg = fs.readFileSync(new URL('../docs/refs/icon/C1.svg', import.meta.url), 'utf8');
  const input = path.join(tmp, 'icon.html');
  fs.writeFileSync(input, '<style>body{margin:0}svg{display:block;width:100%;height:100%}</style>' + svg);
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const pngs = sizes.map((n, i) => {
    const output = path.join(tmp, n + '.png');
    execFileSync(
      shell,
      [
        '--disable-gpu',
        '--default-background-color=00000000',
        '--window-size=' + n + ',' + n,
        '--screenshot=' + output,
        pathToFileURL(input).href,
      ],
      { stdio: 'ignore', timeout: 15000 },
    );
    const png = fs.readFileSync(output),
      at = 6 + i * 16;
    if (png.readUInt32BE(16) !== n || png.readUInt32BE(20) !== n) throw Error('Wrong size');
    header[at] = header[at + 1] = n % 256;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
    return png;
  });
  fs.writeFileSync(new URL('Crew.ico', import.meta.url), Buffer.concat([header, ...pngs]));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
