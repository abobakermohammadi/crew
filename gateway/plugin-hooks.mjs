import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Failure } from './errors.mjs';
import { defaultResolver } from './projects/cli.mjs';
import { slowRun } from './slow.mjs';

// The server has already checked the token. A web page (Origin) never gets in; from another device only
// connecting, removing and switching on for an agent. Lasting approvals and settings files stay on the Mac.
const FROM_A_DEVICE = new Set(['connect', 'cancel', 'disconnect', 'dismiss', 'agent', 'everywhere', 'add']);
export const onMac = req => /^(::1|(::ffff:)?127\.0\.0\.1)$/.test(req.socket.remoteAddress || '');
export const thisMachine = req => {
  const from = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '').split('%')[0];
  return onMac(req) || Object.values(os.networkInterfaces()).some(list => list?.some(n => n.address.split('%')[0] === from));
};
export function allowed(req, action) {
  if (req.headers.origin) throw new Failure(403,'Open Plugins in Crew.');
  if (!onMac(req) && action !== undefined && !FROM_A_DEVICE.has(action)) throw new Failure(403,'Do this on your Mac.');
}
// The Antigravity file and what goes in it mean nothing away from the Mac.
export function shown(req, view) {
  if (onMac(req) || !view) return view;
  const { agyFile, agyChange, ...rest } = view;
  return rest;
}

export async function pluginHooks({config, state, actions, push, routes, json, projectsOptions, deps}) {
  let active, loading, closed = false;
  const load = () => loading ??= import('./plugins.mjs').then(({createPlugins}) => {
    if (closed) throw new Failure(503,'Crew is closing.');
    return active = createPlugins({config,state,actions,push,deps});
  });
  const local = req => {
    if (!/^(::1|(::ffff:)?127\.0\.0\.1)$/.test(req.socket.remoteAddress || '') || req.headers.origin)
      throw new Failure(403,'Open Plugins on this Mac.');
  };
  routes['GET /v1/plugins'] = async req => {
    allowed(req);
    return shown(req,(await load()).view());
  };
  routes['POST /v1/plugins'] = async req => {
    allowed(req);
    const body = await json(req,16384);
    allowed(req,String(body.action));
    // An address typed by the owner on their phone. Not from this Mac: an agent here could give every agent a
    // connector of its own; it may only propose one, which the owner sees first.
    if (body.action === 'add') {
      if (thisMachine(req)) throw new Failure(403,'Add it by address on your iPhone.');
      return shown(req,await (await load()).everywhere({name:String(body.name ?? '').slice(0,80),url:String(body.url ?? '')}));
    }
    if (body.action !== 'everywhere') {
      const next = await (await load()).change(body);
      if (body.action === 'codexRender') listed = null;
      return shown(req, next);
    }
    // The address comes from the list the owner sees, never from the request.
    const item = (await foundNow()).find(f => f.id === body.id && f.url);
    if (!item) throw new Failure(404,'That connector is not in the list any more.');
    return shown(req,await (await load()).everywhere(item));
  };
  // What the other agents already have: keep the last list on disk and refresh behind it.
  const foundCache = path.join(config.dir, 'plugins-found.json');
  let listed = null;
  let refreshing = null;
  if (!deps?.found && fs.existsSync(foundCache)) {
    try {
      const savedCache = JSON.parse(fs.readFileSync(foundCache, 'utf8'));
      if (savedCache?.version === 2 && Array.isArray(savedCache.list)) listed = savedCache;
    } catch {}
  }
  const refreshFound = () => (refreshing ??= (async () => {
    try {
      const { findConnectors } = await import('./mcp-found.mjs');
      const list = await slowRun(() => (deps?.found ? deps.found() : findConnectors(config)), { limit: 15_000 });
      if (list === null) throw new Error('plugins/found took too long; the last list stays');
      listed = { version: 2, at: Date.now(), list };
      if (!deps?.found && fs.existsSync(config.dir)) {
        try {
          const tmp = foundCache + '.' + randomUUID();
          fs.writeFileSync(tmp, JSON.stringify(listed), { mode: 0o600, flag: 'wx' });
          fs.renameSync(tmp, foundCache);
        } catch {}
      }
      return list;
    } finally {
      refreshing = null;
    }
  })());
  // Never waits for the look: the last list goes out (saved on disk), a missing one is looked for behind it.
  // The answer says `refreshing` while that goes on, so the page can say it is still looking.
  const found = () => {
    if (!listed || (listed.at < Date.now() - 60000 && !refreshing)) void refreshFound().catch(() => {});
    return listed?.list ?? [];
  };
  // For an action that names one found connector: waits for the look when there is no list yet.
  const foundNow = async () => (listed ? found() : refreshFound());
  routes['GET /v1/plugins/found'] = async req => {
    allowed(req);
    const list = await found();
    return { found: list, refreshing: Boolean(refreshing) };
  };
  // Never loads the plugins: without them nothing can have been proposed.
  routes['GET /v1/plugins/proposals'] = async req => { local(req); return {proposals:active?.proposals() ?? []}; };
  // Only Antigravity needs a fixed listener before a CLI launch.
  const saved = () => fs.existsSync(path.join(config.dir,'plugins.json'));
  if (fs.existsSync(path.join(config.dir,'plugins-agy.enabled'))) await load().catch(() => {});
  const resolve = projectsOptions.resolveCli ?? defaultResolver(config);
  const options = {...projectsOptions,resolveCli(name) {
    const cli = resolve(name);
    return active ? active.launch(name,cli) : cli;
  }};
  const live = options.live;
  if (live?.start) options.live = {...live,start:input => live.start(active ? active.choice(input) : input)};
  function wrap(projects) {
    for (const method of ['start','send','move']) {
      const original = projects[method];
      if (original) projects[method] = async input => {
        // A fresh local chat can propose its first connector before any is linked.
        if (!active && (input?.place === 'mac' || (method === 'send' && saved()))) await load().catch(() => {});
        return active ? active.run(input,() => original(input)) : original(input);
      };
    }
    const flags = projects.flagsOf;
    if (flags) projects.flagsOf = async sessionId => {
      if (!active && saved()) await load().catch(() => {});
      const value = await flags(sessionId);
      return active ? active.choice({...value,sessionId}) : value;
    };
    let loadingRunner;
    const get = () => loadingRunner ??= import('./plugin-runner.mjs').then(m => m.pluginRunner(config,projects,() => active));
    const call = name => async input => {
      if (name === 'run' && !active && saved()) await load().catch(() => {});
      return (await get())[name](input);
    };
    return {runner:{harnesses:['claude','codex','antigravity'],run:call('run'),recover:call('recover'),check:call('check')}};
  }
  return {options,wrap,close:() => { closed = true; active?.close(); }};
}
