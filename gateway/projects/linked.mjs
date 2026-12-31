// Accounts that are already signed in elsewhere: Orca's own folder per Codex account, and the Mac's normal
// login. Crew only hands such a folder to the `codex` command as CODEX_HOME. Nothing in it is opened,
// copied, moved or changed by Crew, and nobody is ever signed in or out of it from here.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const at = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const mine = (s) => !!s && (process.platform === 'win32' || s.uid === process.getuid());
export const linkedId = (file) => `a-${crypto.createHash('sha256').update(file).digest('hex').slice(0, 16)}`;

export const orcaRoot = (home, platform = process.platform) => path.join(home, ...(platform === 'win32' ? ['AppData', 'Roaming'] : ['Library', 'Application Support']), 'orca', 'codex-accounts');

/** The file Orca leaves in a home it made; the second name since it links chats between accounts. */
export const ORCA_MARKERS = ['.orca-managed-home', '.orca-managed-home-linked'];

/** A home Orca made: marked, a real folder truly inside Orca's own, and the owner's. */
export function orcaHome(root, name) {
  const folder = path.join(root, name, 'home');
  const s = at(folder);
  const marker = ORCA_MARKERS.map((f) => at(path.join(folder, f))).find(Boolean);
  if (!s?.isDirectory() || !mine(s) || !marker?.isFile() || !mine(marker)) return null;
  try {
    return fs.realpathSync(folder).startsWith(fs.realpathSync(root) + path.sep) ? folder : null;
  } catch {
    return null;
  }
}

/** [{id, tool, path, source: 'mac'|'orca', orcaId?}], the Mac's login first. None without Orca accounts. */
/** `keepMac`: an account has moved to Crew, so the Mac's login stays listed when Orca's folders are gone. */
export function discover(home, { keepMac = false } = {}) {
  const root = orcaRoot(home);
  let names = [];
  try {
    names = fs.readdirSync(root).filter((n) => /^[A-Za-z0-9-]{8,64}$/.test(n)).sort();
  } catch {}
  const theirs = names.flatMap((n) => {
    const folder = orcaHome(root, n);
    return folder ? [{ id: linkedId(folder), tool: 'codex', path: folder, source: 'orca', orcaId: n, linked: true }] : [];
  });
  const own = path.join(home, '.codex');
  return (theirs.length || keepMac) && at(own)?.isDirectory() ? [{ id: linkedId(own), tool: 'codex', path: own, source: 'mac', linked: true }, ...theirs] : theirs;
}

/** Whether a linked home keeps its chats in the Mac's own sessions folder (Orca links it there). */
export function sharesSessions(home, folder) {
  try {
    return fs.realpathSync(path.join(folder, 'sessions')) === fs.realpathSync(path.join(home, '.codex', 'sessions'));
  } catch {
    return false;
  }
}

/** `orca account list` for Codex while Orca runs, else null. */
export function orcaAccounts({ env, resolveCli }) {
  let orca;
  return async () => {
    orca ??= (await import('./cli.mjs')).createOrcaCli({ env, resolveCli }); // the gateway loads this file at start
    if (!(await orca.running())) return null;
    const { result } = await orca.json(['account', 'list'], 25_000);
    return result?.codex ?? null;
  };
}
