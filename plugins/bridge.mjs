import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { check } from './http.mjs';

const adapter = fileURLToPath(new URL('./stdio.mjs',import.meta.url));
const server = socket => ({ command:process.execPath, args:[adapter,socket] });
const config = (socket, room) => {
  const entry = server(socket);
  // Room workers cannot read Crew's source directory. Pass only the tiny
  // adapter as a module string without granting any new file permissions.
  if (room) entry.args = ['--input-type=module','-e',fs.readFileSync(adapter,'utf8'),'crew-plugins',socket];
  return {mcpServers:{'crew-plugins':entry}};
};

function serve(connection, ctx, handle) {
  let buffer = '';
  const running = new Map();
  connection.on('error', () => connection.destroy());
  connection.on('close', () => { for (const ctl of running.values()) ctl.abort(); });
  connection.setEncoding('utf8');
  connection.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 131072) return connection.destroy();
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      let message;
      try { message = JSON.parse(buffer.slice(0,i)); } catch { return connection.destroy(); }
      buffer = buffer.slice(i+1);
      if (message?.method === 'notifications/cancelled') running.get(message.params?.requestId)?.abort();
      if (message?.id == null) continue;
      if (running.size >= 8 || running.has(message.id)) return connection.destroy();
      const ctl = new AbortController();
      running.set(message.id,ctl);
      handle(ctx,message,ctl.signal).then(reply => {
        if (!ctl.signal.aborted) {
          if (connection.writableLength > 1048576) connection.destroy();
          else connection.write(JSON.stringify(reply)+'\n');
        }
      }).catch(() => connection.destroy()).finally(() => running.delete(message.id));
    }
  });
}

// One private socket per scope. The adapter forwards JSON only. No RPC parameter
// can select a different project, harness or room.
export function bridge(dir, handle) {
  const sockets = new Map(), clients = new Set();
  function listen(ctx, fixed) {
    const id = JSON.stringify(ctx);
    if (sockets.has(id)) return sockets.get(id).file;
    check(sockets.size < 256);
    const file = path.join(dir, fixed || 'p-' + randomUUID().slice(0,18));
    check(Buffer.byteLength(file) < 104);
    const listener = createServer(c => {
      if (clients.size >= 128) return c.destroy();
      clients.add(c);
      c.pluginScope = id;
      c.on('close', () => clients.delete(c));
      serve(c,ctx,handle);
    });
    const entry = { file, listener };
    sockets.set(id,entry);
    listener.on('error', () => sockets.delete(id));
    listener.listen(file, () => {
      if (!listener.listening) return;
      try { fs.chmodSync(file,0o600); } catch { listener.close(); sockets.delete(id); return; }
      if (!fixed) {
        entry.timer = setTimeout(() => { listener.close(); sockets.delete(id); }, 3600000);
        entry.timer.unref();
      }
    }).unref();
    return file;
  }
  const cli = (ctx, original) => {
    const socket = listen(ctx);
    const pre = [...original.pre];
    if (ctx.agent === 'Claude') {
      pre.push('--mcp-config', JSON.stringify(config(socket,ctx.room)));
      if (ctx.room) pre.push('--allowedTools','mcp__crew-plugins__*');
    }
    if (ctx.agent === 'Codex') {
      const { command,args } = server(socket);
      pre.push('-c','mcp_servers.crew-plugins.command=' + JSON.stringify(command),
        '-c','mcp_servers.crew-plugins.args=' + JSON.stringify(args));
    }
    if (ctx.agent === 'OpenCode') {
      const {command,args} = server(socket);
      const content = {mcp:{'crew-plugins':{type:'local',command:[command,...args],enabled:true}}};
      return {cmd:'/usr/bin/env',pre:['OPENCODE_CONFIG_CONTENT=' + JSON.stringify(content),original.cmd,...pre]};
    }
    return {...original,pre};
  };
  return {
    cli,
    agy: () => JSON.stringify(config(path.join(dir,'plugins-agy.sock')),null,2) + '\n',
    startAgy: () => listen({agent:'Antigravity'},'plugins-agy.sock'),
    stopAgy() {
      const id = JSON.stringify({agent:'Antigravity'});
      sockets.get(id)?.listener.close();
      sockets.delete(id);
      for (const c of clients) if (c.pluginScope === id) c.destroy();
    },
    close() {
      for (const {listener,timer} of sockets.values()) { clearTimeout(timer); listener.close(); }
      for (const c of clients) c.destroy();
      sockets.clear();
    },
  };
}
