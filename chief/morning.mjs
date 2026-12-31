// The "good morning" card: once a day, after a quiet night. Every line comes from a fact Chief already has.
// A model may word it, but what it says is checked against those facts; without one the facts speak for themselves.
import path from 'node:path';
import { cut, dayOf, normal, oneLine, readJson, writeJson } from './util.mjs';
import { fence, mask } from './safety.mjs';
import { parseJson } from './learn.mjs';

const QUIET = 4 * 3600_000;
const FROM_HOUR = 5;
const BACK = 7 * 86400_000;
const RANK = { broken: 0, needs: 1, done: 2 };
const ASK = `Write his good morning note from these facts only. Plain simple English, warm and casual, no hype. Answer with JSON only:
{"lines":[{"text":"one short line","facts":["F1"]}],"first":{"fact":"F1","why":"why that one first, a few words"}}
At most 4 lines. Failed or unfinished things come first. Every line names the project of each fact it cites. Add no numbers, names or claims that are not in the facts.`;

/** Failed, then waiting on him, then done. Each fact: {id, type, who, project, text, agentId?}. */
export function gather({ state, events, finished, questions }) {
  const facts = [], seen = new Set();
  const leads = (state?.agents || []).filter((a) => !a.parentId && a.id !== 'chief');
  const name = (a) => `${a.project} (${a.tool})`;
  const add = (type, who, text, extra = {}) => {
    const key = `${type}:${normal(who)}`;
    if (seen.has(key)) return;
    seen.add(key);
    facts.push({ type, who, project: who.replace(/ \(.*/, ''), text: cut(mask(oneLine(text)), 120), ...extra });
  };
  for (const a of leads) if (a.state === 'failed') add('broken', name(a), `${name(a)} failed: ${a.title}`, { agentId: a.canSend ? a.id : undefined });
  for (const e of events.filter((x) => x.type === 'broken')) {
    const who = e.text.split(' failed:')[0];
    // Fixed since then: not news.
    if (!leads.some((a) => name(a) === who && (a.state === 'done' || a.state === 'working'))) add('broken', who, e.text);
  }
  for (const a of leads) if (a.state === 'waiting') add('needs', name(a), `${name(a)} is waiting on you`);
  for (const q of questions.slice(0, 1)) add('needs', 'Chief', `Chief asks: should it keep "${q.body}"?`, { memory: q.id });
  for (const e of events.filter((x) => x.type === 'done')) add('done', e.text.split(': ')[0], e.text);
  for (const a of leads) if (a.state === 'done') add('done', name(a), `${name(a)}: ${a.title}`);
  for (const f of finished) add('done', f.name, `${f.name}: ${f.titles.join('; ')}${f.count > f.titles.length ? ` and ${f.count - f.titles.length} more` : ''}`);
  return facts.sort((a, b) => RANK[a.type] - RANK[b.type]).map((f, i) => ({ id: `F${i + 1}`, ...f }));
}

const first = (facts) => facts.find((f) => f.type === 'needs' && f.who !== 'Chief') || facts.find((f) => f.type === 'broken') || facts.find((f) => f.type === 'needs') || facts[0];
const WHY = { needs: 'it is stopped until you answer', broken: 'it failed and will not move on its own', done: 'it just finished, so it is your turn' };

export function plainCard(facts) {
  const of = (type) => facts.filter((f) => f.type === type);
  const lines = [
    ...of('broken').slice(0, 2).map((f) => `Broke: ${f.text}.`),
    ...of('needs').slice(0, 2).map((f) => `Needs you: ${f.text}.`),
    of('done').length && `Done: ${cut(of('done').slice(0, 3).map((f) => f.text).join(', '), 130)}.`,
  ].filter(Boolean).slice(0, 5).map((l) => l.replace(/([.?!"]"?)\.$/, '$1'));
  const pick = first(facts);
  return [`Morning. ${lines[0]}`, ...lines.slice(1), `I'd start with ${pick.who}: ${WHY[pick.type]}.`].join('\n');
}

/** The model's version, or null if anything in it cannot be traced to a fact. */
export function checkedCard(answer, facts) {
  const v = parseJson(answer);
  if (!v || !Array.isArray(v.lines) || !v.lines.length || v.lines.length > 5) return null;
  const byId = new Map(facts.map((f) => [f.id, f]));
  const fine = (text, cited) => {
    if (typeof text !== 'string' || !text.trim() || text.length > 140 || /\n|https?:|DRAFT to/i.test(text)) return false;
    const known = cited.map((f) => f.text).join(' ');
    return (text.match(/\d+/g) || []).every((n) => known.includes(n)) && cited.every((f) => normal(text).includes(normal(f.project)));
  };
  const lines = [];
  for (const line of v.lines) {
    const cited = (Array.isArray(line?.facts) ? line.facts : []).map((id) => byId.get(id));
    if (!cited.length || cited.some((f) => !f) || !fine(line.text, cited)) return null;
    lines.push({ text: line.text.trim(), rank: Math.min(...cited.map((f) => RANK[f.type])), cited });
  }
  // Nothing broken or waiting may be left out.
  const said = new Set(lines.flatMap((l) => l.cited.map((f) => f.id)));
  if (facts.filter((f) => f.type !== 'done').slice(0, 4).some((f) => !said.has(f.id))) return null;
  const pick = byId.get(v.first?.fact);
  const why = typeof v.first?.why === 'string' ? v.first.why.trim().replace(/\.$/, '') : '';
  if (!pick || !why || why.length > 100 || (pick.type === 'done' && facts[0].type !== 'done') || !fine(`${pick.project} ${why}`, [pick])) return null;
  return [...lines.sort((a, b) => a.rank - b.rank).map((l) => l.text), `I'd do ${pick.project} first: ${why}.`].join('\n');
}

export function createMorning({ config, providers, now = Date.now }) {
  const file = path.join(config.dataDir, 'morning.json');
  let last = readJson(file, {});
  return {
    at: () => last.at || 0,
    /** ownerAt: when he last said something. */
    due(ownerAt) {
      const t = now();
      return last.day !== dayOf(t) && new Date(t).getHours() >= FROM_HOUR && t - (ownerAt || 0) >= QUIET;
    },
    /** Today is dealt with; `told` when a card is going out. */
    mark(told) {
      last = { day: dayOf(now()), at: told ? now() : last.at };
      writeJson(file, last);
    },
    since: (ownerAt) => Math.max(ownerAt || now() - 86400_000, now() - BACK),
    async write(facts, signal) {
      if (providers.ledger.meter().percent < 100) {
        try {
          const prompt = `${fence('agents and project hub', facts.map((f) => `${f.id} [${f.type}] ${f.text}`).join('\n'))}\n\n${ASK}`;
          const out = await providers.ask({ system: 'You are Chief, his personal head agent. You have no tools.', prompt, outside: true, tier: 'small',
            signal: AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])]) }, { kind: 'morning' });
          const card = checkedCard(out.text, facts);
          if (card) return card;
        } catch {} // no model: the facts speak for themselves
      }
      return plainCard(facts);
    },
  };
}
