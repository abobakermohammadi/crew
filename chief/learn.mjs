// All learning and recall run locally. No model can write a fact, even with a genuine quote.
import path from 'node:path';
import { dayOf, normal, readJson, sha, writeJson } from './util.mjs';
import { eligible } from './safety.mjs';

export function parseJson(text) {
  const m = /\{[\s\S]*\}/.exec(String(text));
  try {
    return m ? JSON.parse(m[0]) : null;
  } catch {
    return null;
  }
}

const DAY = 86_400_000;
const DECISION = /^(?:(?:we|i) (?:decided|agreed|picked|chose|settled on|will use|are going with)|let's (?:use|go with)|decision:)\s/i;
const TASKS = [
  [/\b(?:tests?|testing|test suite)\b/i, 'Testing', 'Run the focused tests, check failures, then report the result.'],
  [/\b(?:bug|fix|debug)\b/i, 'Bug fix', 'Reproduce the bug, isolate the cause, make a small fix and verify it.'],
  [/\b(?:review|audit)\b/i, 'Review', 'Check the changes, verify the risky paths and list findings with evidence.'],
  [/\b(?:summari[sz]e|summary|brief)\b/i, 'Brief', 'Lead with the result, list blockers and end with the next step.'],
  [/\b(?:release|deploy|ship)\b/i, 'Release', 'Check the build and tests, summarize risks and wait for explicit release approval.'],
];
function classify(text) {
  if (/^i want (?:you |to (?:see|know|ask) )|[?]|\b(?:if|maybe|hypothetically|example|quoted?|says?|told me|pretend)\b/i.test(text)) return;
  if (/^(?:always|never|do not ever|from now on)\b/i.test(text)) return 'rule';
  if (/^(?:i (?:now )?(?:prefer|like|love|hate|dislike|want|value)|please (?:keep|reply|answer|speak))\s/i.test(text)) return 'preference';
  if (DECISION.test(text) || /^(?:my (?:\w+ ){1,5}(?:is|are)|i (?:now )?(?:use|own|have|work on|work at|build|run|speak|teach|ship|plan to|aim to)|i(?:'m| am) (?:building|working on|using)|we (?:use|run|build))\s/i.test(text)) return 'fact';
}
const direct = r => r.role === 'owner' && r.typed === true && !r.forwarded && !r.voice && !r.job && !r.source && eligible(r.text);

export function createLearn({ config, providers, memory, conversation, gateway, now = Date.now }) {
  const file = path.join(config.dataDir, 'review.json');
  const plans = new Map();
  function limits(tools) {
    if (Array.isArray(tools)) for (const t of tools) if (t?.id) plans.set(t.id, t);
  }
  function stopped() {
    const meter = providers.ledger.meter();
    return memory.paused() || meter.percent >= 80 || (config.monthlyCapUsd > 0 && meter.apiUsd >= 0.8 * config.monthlyCapUsd) ||
      [...plans.values()].some(t => (!t.windows?.length && ['out', 'low'].includes(t.state)) ||
        t.windows?.some(w => w.used >= 80 && (!w.resetsAt || w.resetsAt > now())));
  }
  function scan(rows) {
    const pending = [], kept = [];
    const tasks = new Map();
    for (const r of rows) {
      if (!direct(r) || !(r.at > memory.since() && r.at >= now() - DAY && r.at <= now())) continue;
      const chat = r.chat || 'chief';
      const body = r.text.trim().replace(/^(?:btw|actually)[, ]+|^(?:remember|note)(?: that|:)?\s+/i, '');
      if (memory.blocked(body)) continue;
      const record = (kind, text, status) => {
        const out = memory.save({ kind, body: text, status, source: 'review', at: r.at, chat, message: r.id });
        if (out.result === 'pending') pending.push(out.memory);
        if (out.result === 'saved') kept.push(out.memory);
      };
      const last = tasks.get(chat);
      tasks.delete(chat);
      const task = TASKS.find(([pattern]) => pattern.test(body));
      if (/^(?:perfect|great job|that worked|worked perfectly|looks good|well done|nailed it|excellent|great work)[!. ]*$/i.test(body) && last && r.at - last.at < 3600_000) {
        const [, name, steps] = last.task;
        if (memory.win(name, sha(chat + ':' + last.id))) record('skill', name + ': ' + steps, 'pending');
      } else if (task && /^(?:please |can you |could you )?(?:run|test|review|audit|debug|fix|summari[sz]e|prepare|deploy|ship|write|build|check)\b/i.test(body)) {
        tasks.set(chat, { task, at: r.at, id: r.id });
      }
      const kind = classify(body);
      if (!kind) continue;
      const risky = kind === 'rule' || /\b(send|allow|approve|pay|buy|post|publish|delete|push|deploy|always|never|without asking|automatically|permission)\b/i.test(body);
      record(kind, body, risky ? 'pending' : 'active');
    }
    return { pending, kept };
  }
  const own = () => conversation.all().filter(r => r.role === 'owner');
  async function rows(since) {
    let other = [];
    try {
      other = await gateway?.ownerMessages?.(since) || [];
    } catch { /* local Alfred history still works without a session feed */ }
    return [...own().map(r => ({ ...r, chat: 'chief' })), ...other].filter(r => direct(r) && r.at >= since && r.at <= now()).sort((a, b) => a.at - b.at);
  }
  return {
    limits, stopped,
    afterChat() {
      return stopped() ? [] : scan(own().slice(-2)).pending;
    },
    async review({ nightly = false } = {}) {
      const day = dayOf(now());
      if (stopped() || (nightly && readJson(file, {}).day === day)) return { skipped: true };
      const recent = await rows(now() - DAY);
      if (stopped()) return { skipped: true };
      const result = scan(recent);
      if (nightly) writeJson(file, { day });
      return result;
    },
    due: () => new Date(now()).getHours() >= 23 && readJson(file, {}).day !== dayOf(now()) && !stopped(),
    async recall(topic) {
      const terms = normal(topic).split(' ').filter(w => w && !['the', 'our', 'a', 'for', 'on'].includes(w));
      const hits = (await rows(0)).reverse().filter(r => {
        const text = r.text.replace(/^(?:remember|note)(?: that|:)?\s+/i, '');
        return DECISION.test(text) && !memory.blocked(text) && terms.length && terms.every(w => normal(text).includes(w));
      });
      return hits.slice(0, 3).map(r => `“${r.text}” — ${r.chat === 'chief' ? 'Alfred' : r.chat}, ${dayOf(r.at)} (${r.id})`).join('\n') ||
        'I couldn’t find a decision in your earlier messages.';
    },
  };
}
