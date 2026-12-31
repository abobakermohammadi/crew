#!/usr/bin/env node
// The owner's apps that may look at a paired PC: public keys only, registered with the owner's token.
// The PC decides which of them it trusts (windows/install.mjs).
//   node gateway/screen-viewers.mjs                lists them
//   node gateway/screen-viewers.mjs remove <code>  removes one; the PC forgets it when next connected
//   node gateway/screen-viewers.mjs allow <code>   takes that back
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Failure } from './errors.mjs';

const MAX = 8;
const GONE = 32;
const file = (dir) => path.join(dir, 'screen-viewers.json');

/** The same 12 hex digits the PC and the apps show. */
export const shortCode = (pub) => crypto.createHash('sha256').update(Buffer.from(pub, 'base64')).digest('hex')
  .slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');

export function loadViewers(dir) {
  try {
    const list = JSON.parse(fs.readFileSync(file(dir), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
const active = (list) => list.filter((v) => !v.removed);
export const offered = (dir) => active(loadViewers(dir)).map(({ pub, name }) => ({ pub, name }));

function save(dir, list) {
  const keep = [...list.filter((v) => v.removed).slice(-GONE), ...active(list).slice(-MAX)];
  fs.writeFileSync(file(dir), JSON.stringify(keep) + '\n', { mode: 0o600 });
}

export function addViewer(dir, { pub, name } = {}) {
  const bytes = typeof pub === 'string' ? Buffer.from(pub, 'base64') : Buffer.alloc(0);
  try {
    if (bytes.length !== 65 || bytes[0] !== 4 || bytes.toString('base64') !== pub) throw Error();
    crypto.ECDH.convertKey(bytes, 'prime256v1'); // throws when it is not a point on the curve
  } catch {
    throw new Failure(400, 'That is not a screen key.');
  }
  const clean = (typeof name === 'string' ? name : '').normalize('NFKD').replace(/[^A-Za-z0-9 ._'-]/g, '').trim().slice(0, 40) || 'A Crew app';
  const list = loadViewers(dir);
  const old = list.find((v) => v.pub === pub);
  // A removed app cannot put itself back.
  if (!old) save(dir, [...list, { pub, name: clean, on: [] }]);
  else if (!old.removed && old.name !== clean) save(dir, list.map((v) => (v === old ? { ...v, name: clean } : v)));
  return { ok: true, code: shortCode(pub), ...(old?.removed ? { removed: true } : {}) };
}

/** A PC says which keys it trusts now. It learns which of them the owner has removed since. */
export function syncViewers(dir, { name, trusted } = {}) {
  const machine = String(name ?? '').replace(/[^A-Za-z0-9 ._'-]/g, '').slice(0, 40);
  const has = new Set(Array.isArray(trusted) ? trusted.slice(0, 32) : []);
  const list = loadViewers(dir);
  let changed = false;
  for (const v of list) {
    const on = new Set(v.on);
    if (has.has(v.pub)) on.add(machine);
    else on.delete(machine);
    if (on.size !== (v.on?.length ?? 0)) v.on = [...on].slice(0, 4), changed = true;
  }
  if (changed) save(dir, list);
  return { removed: list.filter((v) => v.removed).map((v) => v.pub) };
}

function mark(dir, code, removed) {
  const want = String(code).replace(/\s/g, '').toUpperCase();
  const list = loadViewers(dir);
  const hits = list.filter((v) => !!v.removed !== removed && shortCode(v.pub).replace(/\s/g, '') === want);
  for (const v of hits) v.removed = removed;
  if (hits.length) save(dir, list);
  return hits.length;
}
export const removeViewer = (dir, code) => mark(dir, code, true);
export const allowViewer = (dir, code) => mark(dir, code, false);

export const describe = (v) => `${shortCode(v.pub)}  ${v.name}${!v.removed ? ''
  : v.on?.length ? `  removed, waiting for ${v.on.join(', ')}` : '  removed'}`;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { loadConfig } = await import('./config.mjs');
  const { dir } = loadConfig();
  const [verb, ...code] = process.argv.slice(2);
  if (verb === 'remove') {
    console.log(removeViewer(dir, code.join(''))
      ? 'Removed. Your PC forgets it when it is next connected. Run this without words to check. If the PC is out of reach, use Forget Crew Viewers there.'
      : 'No app has that code.');
  } else if (verb === 'allow') console.log(allowViewer(dir, code.join('')) ? 'Allowed again. The PC still asks you.' : 'No removed app has that code.');
  else for (const v of loadViewers(dir)) console.log(describe(v));
}
