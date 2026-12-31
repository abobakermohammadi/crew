// Which paired devices have talked to this server lately, for "iPhone connected" on the Mac. Kept in
// memory only. Addresses are used to tell an old app's push registration apart and are never given out.
const KINDS = ['iphone', 'watch', 'ipad', 'android', 'windows'];
const HEADER = /^(iphone|watch|ipad|android|windows)\/(\d{1,20})$/;
const IPV4_PART = /^(0|[1-9]\d{0,2})$/;
const isAwayAddress = (raw) => {
  const s = String(raw ?? '').trim().replace(/^::ffff:/i, '');
  const parts = s.split('.');
  if (parts.length !== 4 || !parts.every((p) => IPV4_PART.test(p))) return false;
  const n = parts.map(Number);
  return n.every((x) => x >= 0 && x <= 255) && n[0] === 100 && n[1] >= 64 && n[1] <= 127;
};
const isPhoneKind = (kind) => kind !== 'watch' && kind !== 'windows';

export function createDevices(now = () => Date.now()) {
  const seen = new Map(); // kind -> { kind, build?, first, last }
  const told = new Map(); // address -> kind, learned from a push registration
  const reach = new Map(); // kind -> { homeLast, awayLast } — booleans/timestamps only, never addresses
  const note = (kind, build, away = false) => {
    const at = now();
    const old = seen.get(kind);
    seen.set(kind, { kind, ...(build ? { build } : old?.build ? { build: old.build } : {}), first: old?.first ?? at, last: at });
    const prev = reach.get(kind) || { homeLast: null, awayLast: null };
    reach.set(kind, { homeLast: away ? prev.homeLast : at, awayLast: away ? at : prev.awayLast });
  };
  return {
    /** Only ever called for a request that carried the right token. */
    seen(req) {
      const found = HEADER.exec(String(req.headers['x-crew-device'] ?? ''));
      const kind = found?.[1] ?? told.get(req.socket.remoteAddress) ?? 'device';
      note(kind, found?.[2], isAwayAddress(req.socket.remoteAddress));
    },
    /** POST /v1/device says what an app without the header is. */
    registered(req, pushKind) {
      const kind = pushKind === 'phone' ? 'iphone' : pushKind;
      if (!KINDS.includes(kind) || HEADER.test(String(req.headers['x-crew-device'] ?? ''))) return;
      if (told.size > 50) told.clear();
      told.set(req.socket.remoteAddress, kind);
      seen.delete('device');
      note(kind, undefined, isAwayAddress(req.socket.remoteAddress));
    },
    list: () => ({ now: now(), devices: [...seen.values()].sort((a, b) => b.last - a.last) }),
    /** Summary for "Use it away from home": never contains addresses or keys. */
    awaySummary() {
      let homeLast = null;
      let awayLast = null;
      for (const [kind, r] of reach.entries()) {
        if (!isPhoneKind(kind)) continue;
        if (r.homeLast != null && (homeLast == null || r.homeLast > homeLast)) homeLast = r.homeLast;
        if (r.awayLast != null && (awayLast == null || r.awayLast > awayLast)) awayLast = r.awayLast;
      }
      const at = now();
      return {
        homeSeen: homeLast != null,
        anyAway: awayLast != null,
        recentAway: awayLast != null && at - awayLast < 24 * 3600_000,
        homeLast,
        awayLast,
      };
    },
  };
}
