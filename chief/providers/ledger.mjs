// What was used and what the API cost. One line per call; the daily token budget and monthly cap read it.
import path from 'node:path';
import { appendLine, dayOf, readLines } from '../util.mjs';

export function createLedger({ dataDir, dailyTokens, now = Date.now }) {
  const file = path.join(dataDir, 'usage.jsonl');
  let rows = null, held = 0;
  const all = () => (rows ??= readLines(file).filter((r) => r.at > now() - 40 * 86400_000));
  const add = (row) => {
    all().push(row);
    appendLine(file, row);
  };
  const month = (at) => dayOf(at).slice(0, 7);
  return {
    call({ provider, model, usage, kind }) {
      add({ at: now(), provider, model, kind, ...usage });
    },
    spent(usd) {
      add({ at: now(), usd: Math.round(usd * 1e6) / 1e6 });
    },
    /** Money set aside while a call is running, so two calls cannot both fit under the cap. */
    reserve(usd) {
      held += usd;
      return () => (held -= usd);
    },
    monthUsd: () => held + all().reduce((n, r) => (r.usd && month(r.at) === month(now()) ? n + r.usd : n), 0),
    // Cache reads cost about a tenth, so they count a tenth.
    todayTokens: () => Math.round(all().reduce((n, r) => (r.provider && dayOf(r.at) === dayOf(now()) ? n + r.input + r.output + r.cacheWrite + r.cacheRead / 10 : n), 0)),
    meter() {
      const used = this.todayTokens();
      return { used, budget: dailyTokens, percent: dailyTokens ? Math.round((used / dailyTokens) * 100) : 100, apiUsd: Math.round(this.monthUsd() * 100) / 100 };
    },
  };
}
