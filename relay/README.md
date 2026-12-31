# Crew Telegram relay

The Worker forwards versioned, end-to-end encrypted WebSocket frames between a person's Telegram Mini App and their computer. It never holds a bot token, Telegram user id, initData, or decryption key.

## Defaults and limits

- `RELAY_ENABLED` defaults to `"false"` (off).
- Max frame size: **1 MB**.
- Connections per computer (`Place` Durable Object): **1 computer** and **2 phones**.
- Frames per computer per UTC day: **3,000**.
- Whole-relay daily request budget: `MAX_DAILY_REQUESTS` (default **50,000**, well under Cloudflare's 100,000/day free plan, hard-capped at 90,000). When hit, the relay answers in plain words: `"Crew's Telegram app is full for today. The chat still works."`
- New places per day: `MAX_DAILY_NEW_PLACES` (default **500**) and `MAX_DAILY_NEW_PLACES_PER_IP` (default **10** per UTC day, keyed by a daily-rotated HMAC-SHA256 hash — raw IPs are never stored or logged).
- Keep-alive pings use WebSocket hibernation auto-response (`ping` → `pong`) with no wake-ups or polling.
- Inactive computers are forgotten after **30 days** (`deleteAll()` via Durable Object alarm and lazy check).
- No content, addresses, places, keys, or ids are written to logs.

## Owner deployment (personal Cloudflare account)

1. Enable two-step login on the owner’s personal Cloudflare account. Use the separate `crew-relay` Worker and its own Durable Objects; do not attach a domain route. Later, move it to a dedicated Crew account.
2. From `relay/`, install Wrangler in your own environment, run `wrangler login`, and verify `wrangler.jsonc` has no account ID, token, or secret.
3. Keep `RELAY_ENABLED` set to `"false"` during deployment:
   ```sh
   wrangler deploy
   ```
4. Verify the published hashes with `shasum -a 256 -c relay/ASSET-SHA256.txt` from the repository root. Republish the manifest with each change to served assets. Confirm `web/protocol.mjs` matches `relay/protocol.mjs`.
5. In the Cloudflare dashboard for that Worker, set `RELAY_ENABLED` to `"true"`.
6. Put the resulting `https://<worker>.<subdomain>.workers.dev` URL in `relay/address.json` for the next Crew update, or enter a custom address in **Settings > Telegram**. Do **not** add any bot token or secret to the Worker.

## Off switch

Set `RELAY_ENABLED` to `"false"` in the Worker variables (or `wrangler secret` / dashboard). Every request immediately returns `503 { "error": "Relay is off" }`. Individual users can also tap **Disconnect all phones** or turn off the mini app switch in Crew **Settings > Telegram**.

## Hosting your own relay

Anyone can deploy this same `relay/worker.mjs`, `relay/protocol.mjs`, and `relay/wrangler.jsonc` to their own separate Cloudflare account, set their own `RELAY_ENABLED="true"`, publish SHA-256 hashes of their mini app files, and enter their `workers.dev` URL in Crew **Settings > Telegram**.

## Honest limit

The mini app page comes from the relay's owner. Someone who breaks into that Cloudflare account could ship a modified page and see or do what the mini app itself can do (paired-phone routes only — never owner-only routes, passwords, or risky approvals). Use two-step login and review the open code, CSP, and `relay/ASSET-SHA256.txt`. The page uses Telegram Web Events without loading a foreign script; the owner health controls are not yet implemented.

The request counter limits admitted relay traffic; requests arriving after the limit is reached still invoke the Worker and count against the account. It cannot guarantee protection from arbitrary traffic or measure other Workers in the account.

## Owner key and moving later

On the owner's computer, after Crew has created its Telegram relay identity, run `node relay/setup-owner.mjs` from the repository root. It prints only the existing public key; it does not generate or change an identity. `CREW_CONFIG_DIR` selects a non-default Crew configuration directory. Owner health and its `OWNER_KEY` variable are not yet wired into the deployed Worker; printing the key alone does not enable them.

To move later, deploy a separate `crew-relay` in the new account with its own Durable Objects and the same configuration variables, using its own workers.dev address and no domain route. Verify the published asset hashes, set the new address in `relay/address.json`, and distribute a Crew update. Computers using the packaged address reconnect with their existing identities; computers with custom addresses must change that setting themselves. The old and new Durable Object stores do not share counters. Retire the old Worker only after the update has reached its users.
