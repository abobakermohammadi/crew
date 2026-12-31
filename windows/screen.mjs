import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pack, unpacker } from './lib/screen-wire.mjs';
import { exchange, identity } from './screen-seal.mjs';
import { inputLine } from './screen-input.mjs';

const errors = {
  locked: 'Your PC is locked. Unlock it once at the PC.',
  admin: 'Windows is showing a protected screen, such as an admin prompt. Handle it at the PC.',
  capture: 'Crew could not show the screen. Check the display and run Install Crew again.',
  stopped: 'Someone pressed Stop on your PC.',
  idle: 'Screen closed after 10 quiet minutes.',
  display: 'The monitors changed. Open the screen again.',
  denied: 'Windows did not accept that input. Check for an elevated window on your PC.',
  revoked: 'This device is no longer allowed on your PC.',
};

export function nativeScreen({ control, maxSide, event, fail }, launch = spawn) {
  const exe = fileURLToPath(new URL('CrewScreen.exe', import.meta.url));
  const child = launch(exe, [control ? 'control' : 'view', String(maxSide)], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.on('error', fail);
  child.on('close', fail);
  child.stdin.on('error', fail);
  child.stdout.on('error', fail);
  child.stdout.on('data', unpacker(3900000, (type, body) => {
    try {
      if (type === 2) event({ t: 'picture', body });
      else event(JSON.parse(body));
    } catch { fail(); }
  }, fail));
  return {
    write(line) {
      if (child.stdin.writableLength > 64 * 1024) return fail();
      child.stdin.write(line + '\n');
    },
    close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 1500);
      timer.unref();
      child.once('close', () => clearTimeout(timer));
    },
  };
}

export function screenHost({ config, client, native = nativeScreen, now = Date.now, tick = 500, policy = () => config.screen }) {
  // Read again every time: a removed device or switched off control counts at once.
  const read = () => {
    try { return policy(); } catch { return null; }
  };
  const mode = () => {
    const viewers = read()?.viewers ?? [];
    return viewers.length ? (viewers.some((v) => v.control === true) ? 'control' : 'view') : null;
  };
  let current;
  let blockedUntil = 0;
  async function start({ nonce, mode: asked, maxSide }) {
    const refused = { ok: false, error: 'Screen unavailable on this PC.' };
    if (!mode() || current || now() < blockedUntil || !['view', 'control'].includes(asked)
      || typeof nonce !== 'string' || !/^[\w-]{43}$/.test(nonce)) return refused;
    const s = current = {};
    let socket, timer, child, session, ready, waiting = 0, seq = 0;
    let switching = false;
    // Input waits for the whole new picture to be shown, and typing for a click in it.
    let armed = false, focused = false, fullSeq = 0;
    let pub;
    const allowed = () => {
      const v = read()?.viewers.find((v) => v.pub === pub);
      return !!v && (!control || v.control === true);
    };
    let stage = 'e1', used = now(), heard = used, held = 0;
    let control = false;
    let may = false;
    const limit = Number.isInteger(maxSide) ? Math.min(1920, Math.max(480, maxSide)) : 1280;
    function output(body, flags = 4, n = 0) {
      const header = Buffer.from([5, flags, 0, 0, 0, 0, 0, 0]);
      header.writeUInt32BE(n, 4);
      socket.write(pack(2, session.output.seal(header, body)));
    }
    const say = (m) => output(Buffer.from(JSON.stringify(m)));
    function stop(code) {
      if (current !== s) return;
      current = null;
      clearInterval(timer);
      child?.close();
      if (!socket || socket.destroyed) return;
      if (stage === 'live' && Object.hasOwn(errors, code)) {
        say({ t: 'error', code, message: errors[code] });
        socket.end();
        setTimeout(() => socket.destroy(), 1000).unref();
      } else socket.destroy();
    }
    s.stop = stop;
    function event(m) {
      if (current !== s) return;
      if (m.t === 'stopped') blockedUntil = now() + 600000;
      if (Object.hasOwn(errors, m.t)) return stop(m.t);
      if (m.t === 'ready') {
        switching = false;
        armed = focused = false;
        fullSeq = 0;
        ready = m;
        return say({ ...m, control, may });
      }
      if (!ready || m.t !== 'picture' || waiting) return stop('capture');
      if (socket.writableLength > 512 * 1024) return child.write('drop');
      const key = m.body[1] === 1;
      waiting = ++seq;
      if (key && !armed) fullSeq = seq;
      m.body.writeUInt32BE(seq, 4);
      output(m.body, key ? 1 : 0, seq);
    }
    function message(type, data) {
      if (current !== s) return;
      if (socket.writableLength > 4194304 || now() - heard >= (stage === 'live' ? 20000 : 90000)) return stop();
      if (now() - used >= 600000) return stop('idle');
      if (type === 1) {
        const m = JSON.parse(data);
        const record = read();
        const viewer = stage === 'e1' && m.t === 'e1' && m.mode === asked && record?.viewers.find((v) => v.pub === m.pub);
        if (viewer) {
          pub = viewer.pub;
          may = viewer.control === true;
          control = may && asked === 'control';
          const host = exchange(identity(record.key), control ? 'control' : 'view', true);
          session = host.agree(m);
          stage = 'e3';
          socket.write(pack(1, Buffer.from(JSON.stringify({ ...host.hello, sig: session.sig }))));
          return;
        }
        if (stage === 'e3' && m.t === 'e3' && session.verify(m.sig) && allowed()) {
          stage = 'live';
          heard = used = now();
          child = native({ maxSide: limit, control, event, fail: () => stop('capture') });
          if (current !== s) child.close();
          return;
        }
        if (stage === 'live' && waiting && m.seq === waiting && ['ack', 'drop'].includes(m.t)) {
          if (fullSeq && m.seq === fullSeq) armed = m.t === 'ack', fullSeq = 0;
          waiting = 0;
          return child.write(m.t);
        }
        return stop();
      }
      if (stage !== 'live' || type !== 3) return stop();
      const body = session.input.open(data, 1);
      heard = now();
      if (data[0] === 4) return;
      if (data[0] !== 3 || body.readUInt32BE() > body.length - 4) return stop();
      const m = JSON.parse(body.subarray(4, 4 + body.readUInt32BE()));
      if (m.t === 'bye') return stop();
      if (m.t === 'touch') { used = now(); return; }
      if (!ready || switching) return;
      if (m.t === 'keyframe') return child.write('keyframe');
      if (m.t === 'display' && ready.displays.some((d) => d.id === m.id)) {
        switching = true;
        used = now();
        return child.write('display ' + m.id);
      }
      if (!control) return;
      const line = inputLine(m);
      if (!line) return;
      if (line !== 'release') {
        if (!armed || (['text', 'paste', 'key'].includes(m.t) && !focused)) return;
        if (m.t === 'down' || m.t === 'click') focused = true;
      }
      used = now();
      if (m.t === 'down' || (held && m.t === 'move')) held = used;
      if (m.t === 'release' || m.t === 'up') held = 0;
      child.write(line);
    }
    try {
      socket = await client.screen(config.name, nonce);
      if (current !== s) { socket.destroy(); return refused; }
      for (const name of ['error', 'close', 'end']) socket.on(name, () => stop());
      socket.on('data', unpacker(132000, (type, data) => {
        try { message(type, data); } catch { stop(); }
      }, () => stop()));
      timer = setInterval(() => {
        if (now() - heard >= (stage === 'live' ? 20000 : 90000)) return stop();
        if (now() - used >= 600000) return stop('idle');
        if (pub && !allowed()) return stop('revoked');
        if (held && now() - held > 2000) held = 0, child.write('release');
      }, tick);
      return { ok: true };
    } catch {
      stop();
      return refused;
    }
  }
  return { start, get mode() { return mode(); }, stop: () => current?.stop() };
}
