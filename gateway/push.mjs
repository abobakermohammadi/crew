// APNs, only if apns.json exists in the config dir: {keyFile, keyId, teamId, bundleId}.
// Payloads name the tool, project and a short title. Never a command or chat text.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };

export function createPush({ dir, home }) {
  const deviceFile = path.join(dir, 'devices.json');
  const read = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  };
  let devices = read(deviceFile, []);
  if (!Array.isArray(devices)) devices = [];
  let jwt = null;
  let activity = ''; // what the Live Activity was last told
  let seen = null; // agent id -> last state
  const teamFailures = new Map(); // lead id -> workers failed
  const told = new Map(); // approval or agent id -> when we last notified
  const started = Date.now();

  const save = () => fs.writeFileSync(deviceFile, JSON.stringify(devices), { mode: 0o600 });

  function config() {
    const c = read(path.join(dir, 'apns.json'), null);
    if (!c?.keyFile || !c.keyId || !c.teamId || !c.bundleId) return null;
    const keyFile = String(c.keyFile).replace(/^~(?=\/)/, home);
    return { ...c, keyFile: path.resolve(dir, keyFile) };
  }

  function providerToken(c) {
    if (jwt && jwt.keyId === c.keyId && Date.now() - jwt.at < 45 * 60_000) return jwt.value;
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = `${b64({ alg: 'ES256', kid: c.keyId })}.${b64({ iss: c.teamId, iat: Math.floor(Date.now() / 1000) })}`;
    const sig = crypto.sign('sha256', Buffer.from(head), { key: fs.readFileSync(c.keyFile), dsaEncoding: 'ieee-p1363' });
    jwt = { at: Date.now(), keyId: c.keyId, value: `${head}.${sig.toString('base64url')}` };
    return jwt.value;
  }

  // Loaded on the first notification: it is several megabytes nobody needs at rest.
  async function post(c, device, payload, auth, priority) {
    const { default: http2 } = await import('node:http2');
    return new Promise((resolve) => {
      const session = http2.connect(c.host || HOSTS[device.environment]);
      const finish = (status) => {
        clearTimeout(timer);
        session.destroy();
        resolve(status);
      };
      const timer = setTimeout(() => finish(0), 10_000);
      session.on('error', () => finish(0));
      const req = session.request({
        ':method': 'POST',
        ':path': `/3/device/${device.pushToken}`,
        authorization: `bearer ${auth}`,
        ...(device.kind === 'activity'
          ? { 'apns-topic': `${c.bundleId}.push-type.liveactivity`, 'apns-push-type': 'liveactivity' }
          : { 'apns-topic': device.kind === 'watch' ? c.watchBundleId || `${c.bundleId}.watch` : c.bundleId, 'apns-push-type': 'alert' }),
        'apns-priority': String(priority),
      });
      let status = 0;
      req.on('response', (h) => (status = h[':status']));
      req.on('error', () => finish(0));
      req.on('end', () => finish(status));
      req.resume();
      req.end(JSON.stringify(payload));
    });
  }

  async function notify(payload, { live = false, priority = 10 } = {}) {
    const c = config();
    const targets = devices.filter((d) => (d.kind === 'activity') === live);
    if (!c || !targets.length) return;
    let auth;
    try {
      auth = providerToken(c);
    } catch {
      return console.error('crew: the APNs key could not be used');
    }
    await Promise.all(targets.map(async (d) => {
      if ((await post(c, d, payload, auth, priority)) !== 410) return;
      devices = devices.filter((x) => x.pushToken !== d.pushToken);
      save();
    }));
  }

  const send = (payload, options) => notify(payload, options).catch(() => console.error('crew: a notification could not be sent'));

  const once = (key, ms) => {
    if (Date.now() - (told.get(key) || 0) < ms) return false;
    told.set(key, Date.now());
    if (told.size > 500) told.delete(told.keys().next().value);
    return true;
  };

  // CrewActivityAttributes.ContentState in apple/Shared/Activity.swift. The command never goes through
  // Apple: detail is empty, so canAllow is false and Allow needs the app.
  function updateActivity(snapshot) {
    if (!devices.some((d) => d.kind === 'activity')) return;
    const agents = new Map(snapshot.agents.map((a) => [a.id, a]));
    const newest = snapshot.approvals.reduce((n, a) => (!n || a.at > n.at ? a : n), null);
    const content = {
      working: snapshot.agents.filter((a) => a.state === 'working').length,
      waiting: Math.max(snapshot.approvals.length, snapshot.agents.filter((a) => a.state === 'waiting').length +
        (snapshot.hands || []).filter((h) => !h.agentId).length),
    };
    if (newest) {
      const agent = agents.get(newest.agentId);
      content.pending = {
        id: newest.id, kind: agent?.kind ?? 'other', tool: agent?.tool ?? 'agent',
        project: newest.project, title: newest.title.slice(0, 80), detail: '', canAllow: false,
      };
    }
    const signature = JSON.stringify(content);
    if (signature === activity) return;
    const urgent = (content.pending?.id ?? '') !== (activity && JSON.parse(activity).pending?.id || '');
    activity = signature;
    const now = Math.floor(Date.now() / 1000);
    send(
      { aps: { timestamp: now, event: 'update', 'stale-date': now + 600, 'content-state': { ...content, at: snapshot.at } } },
      { live: true, priority: urgent ? 10 : 5 },
    );
  }

  return {
    /** Whether anyone could be notified, so whether it is worth looking while nobody is connected. */
    wanted: () => devices.length > 0 && !!config(),
    /** A notification another part asks for. Fixed words only: never chat text. */
    tell: (title, body, data = {}) => send({ aps: { alert: { title, body }, sound: 'default' }, ...data }),
    register({ pushToken, kind, environment }) {
      if (typeof pushToken !== 'string' || !/^[0-9a-fA-F]{16,400}$/.test(pushToken)) return false;
      if (!['watch', 'phone', 'activity'].includes(kind)) return false;
      const env = environment === 'production' ? 'production' : environment === 'sandbox' || environment === 'development' ? 'sandbox' : null;
      if (!env) return false;
      devices = [...devices.filter((d) => d.pushToken !== pushToken), { pushToken, kind, environment: env }].slice(-20);
      save();
      if (kind === 'activity') activity = ''; // a new card gets the current picture at the next update
      return true;
    },
    /** Called with every new snapshot. */
    update(snapshot, infos, { ready = true } = {}) {
      updateActivity(snapshot);
      for (const a of snapshot.approvals) {
        if (a.at < started - 60_000 || !once(a.id, 24 * 3600_000)) continue;
        const tool = snapshot.agents.find((x) => x.id === a.agentId)?.tool || 'Agent';
        send({
          aps: {
            alert: { title: a.project || 'Crew', body: `${tool}: ${a.title}` },
            sound: 'default',
            // Allow and Deny buttons make no sense for a multiple-choice question.
            ...(a.questions ? {} : { category: 'APPROVAL' }),
          },
          approval: a.id,
          ...(a.agentId ? { agent: a.agentId } : {}),
        });
      }
      for (const h of snapshot.hands || []) {
        if (!once(h.id, 24 * 3600_000)) continue;
        // An agent wrote the reason, so only the project goes through Apple.
        send({ aps: { alert: { title: h.project, body: 'An agent needs your hands' }, sound: 'default' }, hand: h.id, ...(h.agentId ? { agent: h.agentId } : {}) });
      }
      if (!ready) return; // until sub-agents have been looked for once, there is nothing to compare with
      const next = new Map(seen || []);
      for (const a of snapshot.agents) {
        const was = next.get(a.id);
        next.set(a.id, a.state);
        // Workers never buzz one by one, and a lead with a busy team has not finished.
        if (a.parentId || was !== 'working' || a.approvalId) continue;
        if (a.state === 'done' && a.team?.working) continue;
        const what = { done: 'finished', failed: 'failed', waiting: 'needs you' }[a.state];
        if (!what || !once(`${a.id} ${a.state}`, 60_000)) continue;
        send({
          aps: { alert: { title: a.project, body: `${a.tool} ${what}` }, sound: 'default' },
          agent: a.id,
        });
      }
      for (const a of snapshot.agents) {
        if (a.parentId) continue;
        const failures = a.team?.failed || 0;
        const before = teamFailures.get(a.id) ?? (seen ? 0 : failures);
        teamFailures.set(a.id, failures);
        if (failures <= before || !once(`team ${a.id}`, 5 * 60_000)) continue;
        send({
          aps: { alert: { title: a.project, body: `${failures} worker${failures === 1 ? '' : 's'} failed` }, sound: 'default' },
          agent: a.id,
        });
      }
      seen = next;
    },
  };
}
