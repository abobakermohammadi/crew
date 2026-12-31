import { Failure } from '../gateway/errors.mjs';

// Extend only the owner response. Do not put service arguments in the agent,
// Chief, notification or persistence paths.
export function installApprovals(state, actions, notify, ttl = 300000) {
  const pending = new Map(), readers = new Set();
  const list = () => [...pending.values()].map(p => p.item);
  const read = state.read, answer = actions.answer;
  const suffix = () => pending.size ? '.' + [...pending.keys()].join('.') : '';
  const wake = () => { for (const ctl of readers) ctl.abort(); };
  state.read = async ({since,signal,...opts} = {}) => {
    const ctl = new AbortController();
    readers.add(ctl);
    try {
      const tag = suffix();
      const rev = tag && since?.endsWith(tag) ? since.slice(0,-tag.length) : tag ? undefined : since;
      const base = await read({ ...opts, since:rev, signal:signal ? AbortSignal.any([signal,ctl.signal]) : ctl.signal });
      if (!pending.size) return base;
      return { ...base, rev:base.rev + suffix(), approvals:[...list(),...base.approvals] };
    } finally { readers.delete(ctl); }
  };
  actions.answer = async input => {
    if (typeof input.approval !== 'string' || !input.approval.startsWith('plugin-')) return answer(input);
    const p = pending.get(input.approval);
    if (!p) throw new Failure(409,'That plugin request has ended.');
    if (!['allow','deny'].includes(input.behavior)) throw new Failure(400,'Allow or deny this request.');
    p.finish(input.behavior);
    return {ok:true};
  };
  return {
    list,
    ask(item,signal) {
      if (pending.size >= 12 || signal?.aborted) return 'deny';
      return new Promise(resolve => {
        const finish = decision => {
          pending.delete(item.id);
          clearTimeout(timer);
          signal?.removeEventListener('abort',deny);
          wake();
          resolve(decision);
        };
        const deny = () => finish('deny');
        const timer = setTimeout(deny,ttl);
        pending.set(item.id,{item,finish});
        signal?.addEventListener('abort',deny,{once:true});
        wake();
        notify();
      });
    },
    always(id) {
      const p = pending.get(id);
      if (!p?.item.always) throw new Failure(409,'This tool needs a decision every time.');
      p.finish('always');
    },
    close() { for (const p of pending.values()) p.finish('deny'); },
  };
}
