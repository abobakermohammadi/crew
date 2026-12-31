import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const bundled = fileURLToPath(new URL('./CrewPluginKeychain', import.meta.url));
const sign = fileURLToPath(new URL('./sign-helper.sh', import.meta.url));

// A release can bundle the helper. For a source checkout on a developer's
// Mac, provision it once in the private gateway directory before sign-in.
// No service data or account environment ever reaches the compiler.
export function localVault(dir) {
  let pending;
  async function prepare() {
    if (process.platform !== 'darwin') throw new Error('Mac required.');
    const helper = fs.existsSync(bundled) ? bundled : path.join(dir,'CrewPluginKeychain');
    if (!fs.existsSync(helper)) {
      await promisify(execFile)('/bin/sh',[sign,helper],{
        env:{ PATH:'/usr/bin:/bin:/usr/sbin:/sbin', CREW_SIGN_IDENTITY:'-', HOME:process.env.HOME },
        timeout:90000,
      });
    }
    await promisify(execFile)('/usr/bin/codesign',['--verify','--strict',helper],{timeout:10000});
    return keychain(helper);
  }
  const ready = () => pending ??= prepare().catch(e => { pending = null; throw e; });
  const call = op => async (...args) => (await ready())[op](...args);
  return { ready, get:call('get'),put:call('put'),remove:call('remove') };
}

export function keychain(helper, run = execFile) {
  const call = (op, id, value) => new Promise((resolve, reject) => {
    const child = run(helper, [op, id], { timeout: 30000, maxBuffer: 131072, env: {} }, (err, out) => {
      if (err) return reject(new Error('Keychain is unavailable.'));
      resolve(out);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(value);
  });
  return {
    get: async id => JSON.parse(await call('get', id)),
    put: (id, value) => call('put', id, JSON.stringify(value)),
    remove: id => call('remove', id),
  };
}
