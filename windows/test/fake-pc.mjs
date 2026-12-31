import { pathToFileURL } from 'node:url';
// Inject as nativeScreen into createHelper in a disposable test environment.
// Synthetic 320x180 and 32x32 JPEGs. No desktop, keystroke storage or CLI required.
const full = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAABwEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIALQBQAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AI8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/2Q==', 'base64');
const tile = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABQEBAQAAAAAAAAAAAAAAAAAAAAYQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAgACADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCgAnlmAAAAAA//2Q==', 'base64');

export function picture(key) {
  const jpeg = key ? full : tile;
  const b = Buffer.alloc(22);
  b[0] = 2;
  b[1] = +key;
  b.writeUInt16BE(1, 8);
  b.writeUInt16BE(key ? 0 : 64, 10);
  b.writeUInt16BE(key ? 0 : 32, 12);
  b.writeUInt16BE(key ? 320 : 32, 14);
  b.writeUInt16BE(key ? 180 : 32, 16);
  b.writeUInt32BE(jpeg.length, 18);
  return Buffer.concat([b, jpeg]);
}

export function fakePC() {
  const pc = { launches: 0, closed: 0, inputs: 0 };
  pc.native = ({ event, control, maxSide }) => {
    pc.launches++;
    pc.maxSide = maxSide;
    pc.state = (t) => event({ t });
    let pending = false, dirty = true, key = true;
    const draw = () => {
      if (pending || !dirty) return;
      pending = true;
      dirty = false;
      event({ t: 'picture', body: picture(key) });
      key = false;
    };
    const show = (id) => {
      event({ t: 'ready', w: 320, h: 180, id, control,
        displays: [0, 1].map((i) => ({ id: i, w: 320, h: 180, main: !i })) });
      dirty = key = true;
      draw();
    };
    queueMicrotask(() => show(0));
    return {
      close() { pc.closed++; },
      write(line) {
        if (line.startsWith('display ')) return show(Number(line.slice(8)));
        if (line === 'ack' || line === 'drop') pending = false;
        if (line === 'drop' || line === 'keyframe') dirty = key = true;
        else if (line !== 'ack') { pc.inputs++; dirty = true; }
        draw();
      },
    };
  };
  return pc;
}

// Optional dev CLI. Use a disposable development gateway. Implements only the
// screen command, with no access to local sessions, apps or process controls.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { createInterface } = await import('node:readline/promises');
  const { parsePairing } = await import('../config.mjs');
  const { createClient } = await import('../net.mjs');
  const { screenHost } = await import('../screen.mjs');
  const { identity, shortCode } = await import('../screen-seal.mjs');
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const config = parsePairing(await ask.question('Development machine connection line: '), { computer: 'Fake PC' });
  config.screen = { key: identity().key, viewers: [{ pub: (await ask.question('Development viewer public key: ')).trim(), control: true }] };
  ask.close();
  console.log('Test PC code', shortCode(identity(config.screen.key).pub));
  const client = createClient(config);
  const pc = fakePC();
  const host = screenHost({ config, client, native: pc.native });
  const name = config.name;
  for (;;) {
    await client.request('POST', '/v1/machine/report', { name, platform: 'windows', screen: host.mode, sessions: [] });
    const { commands } = await client.request('GET', '/v1/machine/commands?name=' + encodeURIComponent(name) + '&wait=25', undefined, 40000);
    for (const c of commands) {
      const result = c.type === 'screen' ? await host.start(c) : { ok: false };
      await client.request('POST', '/v1/machine/result', { name, id: c.id, ...result });
    }
  }
}
