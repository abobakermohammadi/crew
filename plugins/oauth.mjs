import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { address, check, json, request, ServiceError } from './http.mjs';

const nonce = () => randomBytes(32).toString('base64url');
export class NeedsKey extends Error {}
export class Cancelled extends Error {}
export class TimedOut extends Error {}
const trimSlash = value => String(value || '').replace(/\/$/, '');

const openBrowser = url => new Promise((resolve, reject) => {
  const [cmd, args] = process.platform === 'win32'
    ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin'
      ? ['/usr/bin/open', [url]]
      : ['xdg-open', [url]];
  execFile(cmd, args, { timeout: 10000 }, err => err ? reject(new Error('Could not open the browser.')) : resolve());
});

const browserPage = body => '<!doctype html><meta charset="utf-8"><title>Crew</title>' +
  '<p style="font:16px/1.5 -apple-system,system-ui,sans-serif;margin:48px auto;max-width:420px">' + body + '</p>';

async function document(send, urls, signal) {
  for (const url of new Set(urls)) {
    const res = await send(url, { signal, headers: { accept: 'application/json' } });
    if (res.status === 200) return json(res);
    res.body.destroy?.();
    if (![401,403,404,405].includes(res.status)) throw new Error();
  }
  throw new NeedsKey();
}

async function discover(resource, send, signal) {
  const u = address(resource);
  const probe = await send(resource, { signal, headers: { accept: 'text/event-stream' } });
  probe.body.destroy?.();
  const challenge = probe.headers['www-authenticate'] || '';
  const hint = /\bresource_metadata="([^"]+)"/i.exec(challenge)?.[1];
  const root = u.origin + '/.well-known/oauth-protected-resource';
  const meta = await document(send, [...(hint ? [address(hint).href] : []), root + u.pathname, root], signal);
  const protectedURL = address(meta.resource);
  check(protectedURL.origin === u.origin && (protectedURL.pathname === u.pathname ||
    u.pathname.startsWith(protectedURL.pathname.replace(/\/$/, '') + '/')));
  check(Array.isArray(meta.authorization_servers));
  const issuer = meta.authorization_servers[0];
  const auth = address(issuer);
  check(!auth.search);
  const suffix = auth.pathname.replace(/\/$/, '');
  const server = await document(send, [
    auth.origin + '/.well-known/oauth-authorization-server' + suffix,
    auth.origin + '/.well-known/openid-configuration' + suffix,
    auth.origin + suffix + '/.well-known/openid-configuration',
  ], signal);
  check(trimSlash(server.issuer) === trimSlash(issuer) && Array.isArray(server.code_challenge_methods_supported) &&
    server.code_challenge_methods_supported.includes('S256'));
  const scope = /\bscope="([^"]+)"/i.exec(challenge)?.[1] || meta.scopes_supported?.join(' ');
  return { server, issuer: server.issuer, scope };
}

const oauthErrors = {
  invalid_client: 'The OAuth Client ID or Client Secret was rejected.',
  redirect_uri_mismatch: 'The OAuth client redirect address did not match. Use a Desktop app client.',
  invalid_scope: 'The requested permissions were not allowed for this OAuth client.',
  invalid_grant: 'The sign-in code expired or was already used. Try again.',
  unauthorized_client: 'This OAuth client is not allowed to sign in here.',
};

async function post(send, url, body, type, signal) {
  const res = await send(address(url).href, { method: 'POST', body, signal,
    headers: { accept: 'application/json', 'content-type': type } });
  if ([200,201].includes(res.status)) return json(res);
  let code = '';
  try { code = String((await json(res))?.error || ''); } catch {}
  if (code === 'access_denied') throw new Cancelled();
  if (oauthErrors[code]) throw new ServiceError(oauthErrors[code]);
  throw new ServiceError(`Sign-in request was rejected (${res.status}).`);
}

async function exchange(data, params, send, signal) {
  const body = new URLSearchParams({
    ...params,
    client_id: data.client,
    ...(data.secret ? { client_secret: data.secret } : {}),
    ...(data.omitResource ? {} : { resource: data.resource }),
  });
  const result = await post(send, data.endpoint, body.toString(), 'application/x-www-form-urlencoded', signal);
  check(/^bearer$/i.test(result.token_type) && typeof result.access_token === 'string' && result.access_token);
  return { ...data, access: result.access_token, refresh: result.refresh_token || data.refresh,
    expires: result.expires_in == null ? null : Date.now() + Number(result.expires_in) * 1000 };
}

export function refresh(data, send = request) {
  check(typeof data.refresh === 'string' && data.refresh);
  return exchange(data, { grant_type: 'refresh_token', refresh_token: data.refresh }, send, AbortSignal.timeout(20000));
}

// No Crew callback service on the Internet. Only a deployment with its own public
// client metadata document can use CIMD. The registered redirect must permit variable ports.
export async function signIn(resource, { send = request, open = openBrowser, metadataURL, clientId, clientSecret, signal } = {}) {
  const timer = AbortSignal.timeout(600000);
  const life = signal ? AbortSignal.any([timer, signal]) : timer;
  const abortError = () => signal?.aborted ? new Cancelled() : timer.aborted ? new TimedOut() : new Error('Sign-in did not finish.');
  let server, issuer, scope;
  try {
    ({ server, issuer, scope } = await discover(resource, send, AbortSignal.any([life, AbortSignal.timeout(20000)])));
  } catch (e) {
    if (e instanceof NeedsKey) throw e;
    if (signal?.aborted) throw new Cancelled();
    if (timer.aborted || e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new TimedOut();
    throw e;
  }
  if (!clientId && !server.registration_endpoint && !(server.client_id_metadata_document_supported && metadataURL)) throw new NeedsKey();
  const state = nonce(), verifier = nonce();
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const listener = createServer();
  const path = '/crew/' + createHash('sha256').update(issuer).digest('hex').slice(0, 16);
  listener.listen(0, '127.0.0.1');
  try {
    await once(listener, 'listening', { signal: life });
    const host = '127.0.0.1:' + listener.address().port;
    const redirect = 'http://' + host + path;
    let client;
    if (clientId) client = clientId;
    // The public page lists its return addresses one by one, so it is only for services that register no apps.
    else if (!server.registration_endpoint && server.client_id_metadata_document_supported && metadataURL) client = address(metadataURL).href;
    else {
      const registered = await post(send, server.registration_endpoint, JSON.stringify({
        client_name: 'Crew', redirect_uris: [redirect], token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code','refresh_token'], response_types: ['code'],
      }), 'application/json', life);
      check(!registered.token_endpoint_auth_method || registered.token_endpoint_auth_method === 'none');
      client = registered.client_id;
    }
    check(typeof client === 'string' && client);
    const target = address(server.authorization_endpoint);
    const google = target.hostname === 'accounts.google.com';
    const data = {
      resource, issuer, endpoint: address(server.token_endpoint).href, client,
      ...(clientSecret ? { secret: clientSecret } : {}),
      ...(google ? { omitResource: true } : {}),
    };
    for (const [key, value] of Object.entries({
      response_type: 'code', client_id: client, redirect_uri: redirect,
      ...(google ? { access_type: 'offline' } : { resource }),
      state, code_challenge: challenge, code_challenge_method: 'S256', ...(scope ? { scope } : {}),
    }))
      target.searchParams.set(key, value);
    let used = false;
    const code = await new Promise((resolve, reject) => {
      life.addEventListener('abort', () => reject(abortError()), { once: true });
      listener.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Connection', 'close');
        const url = URL.parse(req.url, redirect);
        const q = url?.searchParams;
        if (used || req.method !== 'GET' || req.headers.host !== host || url?.origin !== 'http://' + host ||
          url.pathname !== path || q.get('state') !== state || q.getAll('state').length !== 1 ||
          ((q.has('iss') || server.authorization_response_iss_parameter_supported) && q.get('iss') !== issuer))
          return res.writeHead(400).end('Invalid request.');
        used = true;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        if (q.has('error') || !q.get('code') || q.getAll('code').length !== 1) {
          const denied = q.get('error') === 'access_denied';
          res.end(browserPage(denied ? 'Sign-in cancelled. You can close this.' : 'Could not sign in. Return to Crew to try again.'));
          reject(denied ? new Cancelled() : new Error('The service did not approve sign-in.'));
        } else {
          res.end(browserPage('Connected. You can close this.'));
          resolve(q.get('code'));
        }
      });
      open(target.href).catch(reject);
    });
    return await exchange(data, { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier }, send, life);
  } catch (e) {
    if (e instanceof Cancelled || e instanceof TimedOut || e instanceof NeedsKey) throw e;
    if (signal?.aborted) throw new Cancelled();
    if (timer.aborted || e?.name === 'TimeoutError') throw new TimedOut();
    throw e;
  } finally {
    listener.close();
    listener.closeAllConnections();
  }
}
