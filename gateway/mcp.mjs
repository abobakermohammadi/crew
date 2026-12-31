#!/usr/bin/env node
// MCP server (stdio) with three tools for agents: ask_for_hands, share and note_struggle. It can do nothing else.
// It talks to the gateway on this Mac only, with the agent token.
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const dir = process.env.CREW_CONFIG_DIR || path.join(os.homedir(), '.config', 'crew');
const port = Number(process.env.CREW_PORT || 3300);
const POLL = 25;

const TOOLS = [
  {
    name: 'ask_for_hands',
    description: 'Ask the person to do a step only they can do (sign in, 2FA, a system pop-up, a CAPTCHA). Their phone and watch are notified. Waits up to 30 minutes and returns "done", "skipped" or "timed out". Never put passwords or codes in the reason.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'What they need to do, in one short sentence.' },
        app: { type: 'string', description: 'The app on the Mac where it is.' },
        url: { type: 'string', description: 'A web page it concerns.' },
      },
      required: ['reason'],
    },
  },
  {
    name: 'note_struggle',
    description: 'Once per run, note one thing that went wrong, in 200 characters or less, for the maker. Never include chat text, file names, paths, project or account names, mail, addresses, tokens or command lines.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'One short line about what went wrong, max 200 characters.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'share',
    description: 'Show the person something worth seeing in the Crew feed: an idea, a result, a question, or a screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        text: { type: 'string' },
        image_path: { type: 'string', description: 'Full path of a png, jpg, gif or webp up to 20 MB.' },
        url: { type: 'string' },
        kind: { type: 'string', enum: ['idea', 'result', 'question'] },
      },
      required: ['title'],
    },
  },
];

function request(method, route, body) {
  let token, ca;
  try {
    token = fs.readFileSync(path.join(dir, 'agent-token'), 'utf8').trim();
    ca = fs.readFileSync(path.join(dir, 'cert.pem'));
  } catch {
    return Promise.reject(new Error('Crew is not set up on this Mac. Start the gateway once.'));
  }
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({
      host: '127.0.0.1', port, method, path: route, ca, servername: 'localhost', agent: false,
      headers: { 'X-Crew-Agent-Token': token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        try {
          const json = JSON.parse(text);
          res.statusCode === 200 ? resolve(json) : reject(new Error(json.error || 'Crew refused that.'));
        } catch {
          reject(new Error('Crew gave no answer.'));
        }
      });
    });
    req.setTimeout((POLL + 15) * 1000, () => req.destroy(new Error('timeout')));
    req.on('error', () => reject(new Error('The Crew gateway is not running.')));
    req.end(data ?? undefined);
  });
}

const cancelled = new Set();
let noted = false; // one struggle note per run (this MCP process)
const who = () => ({ pid: process.pid, cwd: process.cwd() });
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

async function callTool(id, name, args) {
  if (name === 'note_struggle') {
    if (noted) throw new Error('One note per run already.');
    const text = String(args?.text ?? '').trim();
    if (!text || text.length > 200) throw new Error('Write one short line, 200 characters at most.');
    await request('POST', '/agent/note', { text, ...who() });
    noted = true;
    return 'Noted.';
  }
  if (name === 'share') {
    await request('POST', '/agent/share', { ...args, ...who() });
    return 'Shared.';
  }
  if (name !== 'ask_for_hands') throw new Error('There is no such tool.');
  const hand = await request('POST', '/agent/hands', { reason: args.reason, app: args.app, url: args.url, ...who() });
  const until = Date.now() + 30 * 60_000;
  while (Date.now() < until) {
    if (cancelled.has(id)) return request('DELETE', `/agent/hands?id=${hand.id}`).then(() => null);
    const r = await request('GET', `/agent/hands?id=${hand.id}&wait=${POLL}`);
    if (r.result) return r.result;
  }
  return 'timed out';
}

async function handle(m) {
  if (m.method === 'notifications/cancelled') return void cancelled.add(m.params?.requestId);
  if (m.id === undefined) return;
  if (m.method === 'initialize') {
    return send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'crew', version: '1' } } });
  }
  if (m.method === 'ping') return send({ id: m.id, result: {} });
  if (m.method === 'tools/list') return send({ id: m.id, result: { tools: TOOLS } });
  if (m.method !== 'tools/call') return send({ id: m.id, error: { code: -32601, message: 'Unknown method' } });
  try {
    const text = await callTool(m.id, m.params?.name, m.params?.arguments || {});
    if (text !== null) send({ id: m.id, result: { content: [{ type: 'text', text }] } });
  } catch (e) {
    send({ id: m.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } });
  }
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  handle(m);
});
// The agent is gone: stop, and the gateway drops whatever was still open.
input.on('close', () => process.exit(0));
