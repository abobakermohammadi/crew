import { address, check, events, json, request, ServiceError } from './http.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const info = { name: 'crew-plugins', version: '1' };

export class Reconnect extends ServiceError {}

export async function mcp(url, token, work, send = request, signal) {
  const stop = new AbortController();
  const timeout = AbortSignal.timeout(60000);
  const headers = { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream' };
  const opts = { signal: AbortSignal.any([stop.signal, timeout, ...(signal ? [signal] : [])]) };
  let next = 0, stream, endpoint = url;
  const post = async message => {
    const res = await send(endpoint, { ...opts, method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(message) });
    if (res.status === 401) throw new Reconnect('The service rejected that key or sign-in (401).');
    if (res.status === 403) throw new Reconnect('Access was denied by the service (403). Check permissions or scopes.');
    return res;
  };
  async function rpc(method, params = {}) {
    const note = method.startsWith('notifications/');
    const id = note ? undefined : ++next;
    const msg = { jsonrpc: '2.0', id, method, params };
    let res = await post(msg);
    if (id === 1 && [404,405].includes(res.status)) {
      res.body.destroy?.();
      const sse = await send(url, { ...opts, headers: { ...headers, accept: 'text/event-stream' } });
      check(sse.status === 200);
      stream = events(sse);
      const event = (await stream.next()).value;
      check(event?.type === 'endpoint');
      endpoint = new URL(event.data, url).href;
      check(address(endpoint).origin === address(url).origin);
      res = await post(msg);
    }
    if (res.status < 200 || res.status >= 300) {
      res.body?.destroy?.();
      throw new ServiceError(`The service returned HTTP ${res.status}. Try again.`);
    }
    if (id === 1 && res.headers['mcp-session-id']) headers['mcp-session-id'] = res.headers['mcp-session-id'];
    if (note || stream) res.body.destroy?.();
    if (note) return;
    let reply;
    if (stream || res.headers['content-type']?.includes('text/event-stream')) {
      const source = stream || events(res);
      while (true) {
        const event = (await source.next()).value;
        check(event);
        if (event.type !== 'message') continue;
        reply = JSON.parse(event.data);
        if (reply.id === id && !reply.method) break;
      }
      if (!stream) await source.return();
    } else reply = await json(res);
    check(reply.id === id && reply.jsonrpc === '2.0' && reply.result && !reply.error);
    return reply.result;
  }
  try {
    const init = await rpc('initialize', { protocolVersion: versions[0], capabilities: {}, clientInfo: info });
    check(versions.includes(init.protocolVersion));
    if (!stream) headers['mcp-protocol-version'] = init.protocolVersion;
    await rpc('notifications/initialized');
    return await work(rpc);
  } finally {
    stop.abort();
  }
}

export async function listTools(rpc) {
  let cursor, tools = [];
  do {
    const page = await rpc('tools/list', { cursor });
    check(Array.isArray(page.tools) && (!page.nextCursor || page.tools.length));
    tools.push(...page.tools);
    check(tools.length <= 512 && JSON.stringify(tools).length <= 2 ** 21);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}
