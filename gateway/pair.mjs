#!/usr/bin/env node
// Prints the crew:// pairing link and a QR code of it.
// The link holds the token: treat it like a password.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { computerName, here, lanAddresses, loadConfig, localNames } from './config.mjs';
import { offered } from './screen-viewers.mjs';

export function pairingLink({ token, fp, port, name, addresses, scheme = 'crew', viewers, machine }) {
  // The name last: it still finds this Mac when the router has given it a new address.
  const urls = [...addresses.lan, ...addresses.tailscale, ...(addresses.names ?? [])].map((host) => `https://${host}:${port}`);
  const data = { v: 1, urls, token, fp, name, ...(machine ? { machine } : {}), ...(viewers?.length ? { viewers } : {}) };
  return `${scheme}://pair?d=${Buffer.from(JSON.stringify(data)).toString('base64url')}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const config = loadConfig();
  const local = process.argv.includes('--local');
  const addresses = local ? { lan: ['127.0.0.1'], tailscale: [] } : { ...lanAddresses(), names: localNames() };
  if (!addresses.lan.length && !addresses.tailscale.length) {
    console.error('This Mac has no Wi-Fi or Tailscale address. Connect it first.');
    process.exit(1);
  }
  const machine = process.argv.includes('--machine'); // for the Windows helper, see docs/MACHINE.md
  const windows = process.argv.includes('--windows'); // one line for the Windows installer: the app and its helper
  const link = pairingLink({ ...config, name: computerName(), addresses, machine: undefined, ...(machine ? { token: config.machineToken, scheme: 'crew-machine', viewers: offered(config.dir) }
    : windows ? { scheme: 'crew-windows', machine: config.machineToken, viewers: offered(config.dir) } : {}) });
  try {
    if (machine || windows || local) throw new Error('no QR needed');
    const qr = createRequire(import.meta.url)(path.join(here, 'vendor', 'qrcode-terminal'));
    qr.generate(link, { small: true });
  } catch {}
  console.log(`\n${link}\n\nThis link is a password for your agents. Do not share it.`);
}
