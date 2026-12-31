import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Failure } from './errors.mjs';
import { defaultResolver } from './projects/cli.mjs';
import { bridge } from '../plugins/bridge.mjs';
import { createStore, agents } from '../plugins/store.mjs';
import { createServer } from '../plugins/server.mjs';
import { installApprovals } from '../plugins/approvals.mjs';
import { note } from './struggles.mjs';

export function createPlugins({ config, state, actions, push, deps = {} }) {
  const { dir,home,env } = config;
  const scope = new AsyncLocalStorage();
  const notice = text => Promise.resolve(push.tell('Plugins',text)).catch(() => {});
  const approvals = installApprovals(state,actions,() => notice('A plugin needs your approval.'));
  const store = createStore({ dir, metadataURL:env.CREW_PLUGIN_CLIENT_METADATA ?? 'https://abobakerbuilds.com/crew/client.json', ...deps, changed(event,id) {
    if (event === 'proposal') notice('Review a suggested plugin on your Mac.');
    else server.forget(id);
  } });
  const server = createServer(store,approvals);
  const sockets = bridge(dir,server.handle);
  const agyFile = path.join(home,'.gemini','config','mcp_config.json');

  const agyMarker = path.join(dir,'plugins-agy.enabled');
  let agy = fs.existsSync(agyMarker);
  const agyChange = agy ? fs.readFileSync(agyMarker,'utf8') : sockets.agy();
  if (agy) sockets.startAgy();

  function settings(enable) {
    // Create only. Never merge into a settings file that may contain credentials.
    if (enable === true && !agy) {
      fs.mkdirSync(path.dirname(agyFile),{recursive:true,mode:0o700});
      fs.writeFileSync(agyFile,agyChange,{flag:'wx',mode:0o600});
      fs.writeFileSync(agyMarker,agyChange,{mode:0o600});
      agy = true;
      sockets.startAgy();
    } else if (enable === false && agy) {
      const stat = fs.lstatSync(agyFile);
      if (!stat.isFile() || stat.size !== Buffer.byteLength(agyChange) || fs.readFileSync(agyFile,'utf8') !== agyChange)
        throw new Failure(409,'Settings changed outside Crew. Remove crew-plugins in Antigravity.');
      fs.unlinkSync(agyFile);
      fs.unlinkSync(agyMarker);
      agy = false;
      sockets.stopAgy();
    }
  }
  const names = text => store.view().filter(s => String(text || '').toLowerCase().includes(s.name.toLowerCase())).map(s => s.id);
  const enabled = () => store.view().some(s => s.linked);
  function context(input) {
    const session = input.sessionId && state.sessions?.().find(s => s.sessionId === input.sessionId);
    return { project:input.id,chat:session?.agentId || input.sessionId,names:names(input.task || input.prompt || input.text) };
  }
  const agentFor = new Map([['claude','Claude'],['codex','Codex'],['opencode','OpenCode']]);
  function launch(name,cli) {
    const ctx = scope.getStore();
    if (!ctx || !cli || !agentFor.has(name)) return cli;
    return sockets.cli({...ctx,agent:agentFor.get(name)},cli);
  }
  function skills() {
    const byName = new Map();
    for (const [folder,agent] of [['.claude','Claude'],['.codex','Codex'],['.agents','OpenCode'],['.gemini','Antigravity']]) {
      const root = path.join(home,folder,'skills');
      try {
        for (const d of fs.readdirSync(root,{withFileTypes:true})) {
          if (!d.isDirectory() || !/^[\w.-]{1,80}$/.test(d.name) || !fs.existsSync(path.join(root,d.name,'SKILL.md'))) continue;
          if (!byName.has(d.name)) byName.set(d.name,{id:'skill-'+d.name,name:d.name,agents:[]});
          byName.get(d.name).agents.push(agent);
        }
      } catch {}
    }
    return [...byName.values()];
  }
  async function codexRender() {
    const run = deps.runCodex ?? ((args) => new Promise((resolve, reject) => {
      const cli = defaultResolver(config)('codex');
      if (!cli) return reject(new Failure(404, 'Codex CLI was not found on this computer.'));
      execFile(cli.cmd, [...(cli.pre || []), ...args], { env, cwd: home, timeout: 180_000, maxBuffer: 1024 * 1024 }, (err, out, stderr) => {
        if (err) return reject(Object.assign(err, { stderr: String(stderr || out || '') }));
        resolve(String(out || ''));
      });
    }));
    try {
      await run(['mcp', 'add', 'render', '--url', 'https://mcp.render.com/mcp', '--oauth-client-id', 'codex']);
    } catch (e) {
      if (e instanceof Failure) throw e;
      if (!/already exists/i.test(String(e?.stderr || e?.message || ''))) {
        throw new Failure(400, 'Could not add Render in Codex.');
      }
    }
    try {
      await run(['mcp', 'login', 'render']);
    } catch (e) {
      if (e instanceof Failure) throw e;
      throw new Failure(400, 'Could not finish Render sign-in in Codex.');
    }
  }
  const view = () => ({ plugins:store.view(), skills:skills(), agents, approvals:approvals.list(), grants:server.grants(),
    agy, agyFile, agyChange, agyOccupied:!agy && fs.existsSync(agyFile) });
  return {
    view, launch,
    proposals: () => store.view().filter(s => s.proposed).map(({id,name,url,summary,chat,linked,waiting,needsKey,cancelled,timedOut,error}) => ({id,name,url,summary,chat,linked,waiting,needsKey,cancelled,timedOut,error})),
    async everywhere(item) {
      try { await store.add(item); } catch { note({ kind: 'connector', where: 'connector', code: 'connector_failed' }); throw new Failure(400,'Could not add that connector. Check the list on this page.'); }
      return view();
    },
    run: (input,fn) => (!input.place || input.place === 'mac') ? scope.run(context(input),fn) : fn(),
    choice(input) {
      if (!scope.getStore() && !enabled()) return input;
      const flags = sockets.cli({...(scope.getStore() || context(input)),agent:'Claude'},{pre:[]});
      return {...input,choice:[...(input.choice || []),...flags.pre]};
    },
    room(input,argv) {
      if (!input.tmp || !enabled() || !['read','write'].includes(input.access)) return argv;
      const room = path.basename(path.dirname(input.tmp));
      const agent = agentFor.get(input.member.harness);
      if (!/^[a-f0-9]{10}$/.test(room) || !agent) return argv;
      const flags = sockets.cli({agent,room,names:names(input.prompt)},{pre:[]}).pre;
      const index = agent === 'Claude' && argv[0] === '-p' && argv[1]?.startsWith('(version') ? 3 : 0;
      return [...argv.slice(0,index),...flags,...argv.slice(index)];
    },
    async change(body) {
      try {
        if (body.action === 'always') approvals.always(body.id);
        else if (body.action === 'forget') server.forget(body.id);
        else if (body.action === 'antigravity' && body.confirm === agyChange) settings(body.on);
        else if (body.action === 'codexRender') await codexRender();
        else await store.change(body);
        return view();
      } catch (e) {
        if (e instanceof Failure) throw e;
        note({ kind: 'connector', where: 'connector', code: 'connector_failed' });
        throw new Failure(400,'Could not change that plugin. Check its settings on the Mac.');
      }
    },
    close() { approvals.close(); sockets.close(); store.close(); },
  };
}
