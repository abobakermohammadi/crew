// The owner's subscriptions do the work through the official CLIs, in their order (default Claude, Codex, agy);
// the API only if the owner put it in the order. A spent account rests until its reset.
// Resting with growing waits when no reset time is named follows an idea in Hermes Agent's fallback_cooldown.py.
import path from 'node:path';
import { clockOf, readJson, writeJson } from '../util.mjs';
import { createAgy } from './agy.mjs';
import { createApi } from './api.mjs';
import { createClaude } from './claude.mjs';
import { createCodex } from './codex.mjs';
import { createLedger } from './ledger.mjs';
import { ProviderError } from './limits.mjs';

const STEP = { limit: 30 * 60_000, busy: 60_000, auth: 3600_000 };

export function createProviders({ config, now = Date.now, fetchImpl, spawnImpl, providers }) {
  const ledger = createLedger({ dataDir: config.dataDir, dailyTokens: config.dailyTokens, now });
  const list = providers || [createClaude({ config, spawnImpl, now }), createCodex({ config, spawnImpl, now }), createAgy({ config, spawnImpl, now }),
    createApi({ config, ledger, fetchImpl, now })];
  const byName = (name) => list.find((p) => p.name === name);
  const file = path.join(config.dataDir, 'resting.json');
  const resting = readJson(file, {});
  let last = null, warning = null;
  const out = new Map(); // harness -> until, from the gateway's Limits. Kept apart from `resting`, which the gateway reads back.
  const save = () => writeJson(file, resting);

  function rest(name, e) {
    const times = (resting[name]?.times || 0) + 1;
    const until = e.until || now() + Math.min((STEP[e.kind] || STEP.busy) * 2 ** (times - 1), 4 * 3600_000);
    resting[name] = { until, times, why: e.kind };
    save();
    return until;
  }

  return {
    ledger,
    /** tools: the gateway's Limits. "unknown" changes nothing. */
    limits(tools) {
      for (const t of tools) {
        if (t.state === 'ok' || t.state === 'low') out.delete(t.id);
        if (t.state !== 'out') continue;
        const resets = (t.windows || []).filter((w) => w.used >= 100 && w.resetsAt > now()).map((w) => w.resetsAt);
        // No reset time named: believe it for half an hour.
        out.set(t.id, resets.length ? Math.max(...resets) : now() + 30 * 60_000);
      }
    },
    /** Who answers if `name` cannot. */
    nextAfter(name) {
      return config.order.map(byName).find((p) => p && p.name !== name && (!p.enabled || p.enabled()) && !(out.get(p.name) > now()) && !(resting[p.name]?.until > now()))?.label || null;
    },
    warning: () => (warning && warning.until > now() ? warning : null),
    resting: () => Object.fromEntries([...Object.entries(resting).map(([k, r]) => [k, r.until]), ...out].filter(([, until]) => until > now())),
    status() {
      return list.map((p) => ({
        name: p.name,
        on: p.enabled ? p.enabled() : true,
        ...(resting[p.name]?.until > now() ? { restingUntil: resting[p.name].until, why: resting[p.name].why } : {}),
      }));
    },
    /**
     * request: {system, prompt, bare?, outside?, images?, tier, onText, signal}. choice: {harness, model, effort}, the
     * owner's pick, tried first. note(line) is called for every switch, so the journal can say it.
     */
    async ask(request, { note, kind = 'chat', choice = {} } = {}) {
      const failed = [];
      const order = [...new Set([choice.harness, ...config.order].filter(Boolean))].map(byName).filter(Boolean);
      let skippedStrict = false;
      const gone = [];
      for (const p of order) {
        if (p.enabled && !p.enabled()) {
          if (p.name === choice.harness) failed.push(`${p.label} is off`);
          continue;
        }
        // A harness with no hard "no tools" switch never sees pictures or outside text.
        const soft = p.strict === false;
        if (soft && (request.outside || request.images?.length)) {
          skippedStrict = true;
          continue;
        }
        if (out.get(p.name) > now()) {
          const said = `${p.label} is out till ${clockOf(out.get(p.name), now())}`;
          (p.name === choice.harness ? failed : gone).push(said);
          continue;
        }
        if (resting[p.name]?.until > now()) {
          if (p.name === choice.harness) failed.push(`${p.label} is resting till ${clockOf(resting[p.name].until, now())}`);
          continue;
        }
        const picked = !choice.harness || p.name === choice.harness ? choice : {};
        try {
          const out = await p.ask({ ...request, prompt: soft && request.bare ? request.bare : request.prompt, model: picked.harness ? picked.model : undefined, effort: picked.effort });
          delete resting[p.name];
          save();
          ledger.call({ provider: p.name, model: out.model, usage: out.usage, kind });
          if (out.warning) warning = out.warning;
          if (gone.length && last !== p.name) failed.unshift(...gone);
          if (failed.length) note?.(`${failed.join(', ')}, ${p.label} took over`);
          else if (last && last !== p.name && p === order[0] && !choice.harness) note?.(`${p.label} is back`);
          last = p.name;
          return { ...out, provider: p.name, label: p.label };
        } catch (e) {
          if (!(e instanceof ProviderError)) throw e;
          if (e.kind === 'stopped' || e.kind === 'refused') throw e;
          request.onText?.(''); // whatever half answer was shown is thrown away
          if (e.kind === 'cap') failed.push(e.message.replace(/\.$/, ''));
          else if (e.kind === 'failed') failed.push(`${p.label} failed`);
          else {
            const until = rest(p.name, e);
            failed.push(e.kind === 'auth' ? `${p.label} is not signed in` : `${p.label} is resting till ${clockOf(until, now())}`);
          }
        }
      }
      const times = order.flatMap((p) => [resting[p.name]?.until, out.get(p.name)]).filter((t) => t > now());
      const all = [...gone, ...failed];
      const why = all.length ? all.join(', ') : 'Every account is resting';
      const also = skippedStrict ? ' Antigravity is not used for outside videos or pages.' : '';
      throw new ProviderError('none', `${why}.${also} ${times.length ? `I can try again at ${clockOf(Math.min(...times), now())}.` : 'Try again in a bit.'}`);
    },
  };
}
