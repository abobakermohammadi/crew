#!/usr/bin/env node
// Claude Code PermissionRequest hook. It asks the Crew gateway on this Mac, so the owner can answer from a
// device. It acts only in away mode or for runs Crew started, never allows anything by itself, and on any
// problem (gateway down included) says nothing, so Claude Code asks in its own window.
// Registered by the owner, never by Crew: docs/WITHOUT-PHONE-DECK.md.
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = process.env.CREW_CONFIG_DIR || path.join(os.homedir(), '.config', 'crew');
const quiet = () => process.exit(0);
if (!process.env.CREW_RUN && !fs.existsSync(path.join(dir, 'away'))) quiet();
setTimeout(quiet, 590_000).unref();

let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  let ev, token, ca;
  try {
    ev = JSON.parse(input);
    token = fs.readFileSync(path.join(dir, 'agent-token'), 'utf8').trim();
    ca = fs.readFileSync(path.join(dir, 'cert.pem'));
  } catch {
    return quiet();
  }
  const body = JSON.stringify({ ...ev, deck_run: process.env.CREW_RUN || null });
  const req = https.request(
    { host: '127.0.0.1', port: Number(process.env.CREW_PORT) || 3300, path: '/agent/approval', method: 'POST', ca, servername: 'localhost',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Crew-Agent-Token': token } },
    (res) => {
      let out = '';
      res.on('data', (d) => (out += d));
      res.on('error', quiet);
      res.on('end', () => {
        try {
          const d = JSON.parse(out);
          if (res.statusCode === 200 && (d.behavior === 'allow' || d.behavior === 'deny')) {
            const decision = { behavior: d.behavior };
            if (d.updatedInput) decision.updatedInput = d.updatedInput;
            if (d.behavior === 'deny') decision.message = d.message || 'Denied from the phone.';
            return process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }), quiet);
          }
        } catch {}
        quiet();
      });
    },
  );
  // A gateway that is there connects at once; a stuck one is not waited for.
  const stuck = setTimeout(quiet, 3000);
  req.on('socket', (s) => s.once('secureConnect', () => clearTimeout(stuck)));
  req.on('error', quiet);
  req.end(body);
});
