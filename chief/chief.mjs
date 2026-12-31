// createChief(deps): what the gateway wires in. See README.md.
import fs from 'node:fs';
import path from 'node:path';
import { loadChiefConfig } from './config.mjs';
import { createPack } from './pack.mjs';
import { createProactive } from './proactive.mjs';
import { createSessions, ownerTurn } from './sessions.mjs';
import { intentOf, remindAt, wantsBig } from './intents.mjs';
import { createLearn } from './learn.mjs';
import { createProviders } from './providers/index.mjs';
import { createHarnesses, NAMES } from './providers/harnesses.mjs';
import { createChoices, describe, parseSwitch } from './providers/choice.mjs';
import { createConversation } from './store/conversation.mjs';
import { createMemory } from './store/memory.mjs';
import { createIndex } from './store/index.mjs';
import { createSync } from './sync.mjs';
import { createHub } from './hub.mjs';
import { createMorning, gather } from './morning.mjs';
import { createTelegram } from './telegram.mjs';
import { usageWords } from './usage-words.mjs';
import { mask } from './safety.mjs';
import { clockOf, cut, dayOf, mkdir, newId, oneLine, readJson, sha, writeFile, writeJson } from './util.mjs';

export const AGENT_ID = 'chief';
const MAX_TEXT = 8000;
const URL_IN = /\bhttps?:\/\/[^\s<>"']+/i;
const HELP = 'Say "what\'s running", "brief", "limits", "feed", "tell <agent>: …", "remember …", "forget that", "undo", "remind me in 20 min to …", "less of this", "/model", "use codex", "think hard …", or send me a link, video, photo or voice note.';
// What the small on-device model may choose. Nothing that writes or sends.
const SORTABLE = new Set(['status', 'brief', 'limits', 'feed', 'help']);

export function createChief(deps = {}) {
  const { gateway, sort, transcribe, notify, locker, now = Date.now } = deps;
  const config = deps.config?.dataDir ? deps.config : loadChiefConfig(deps.config || {});
  const conversation = createConversation({ dataDir: config.dataDir, now });
  const localMemory = path.join(config.dataDir, 'memory');
  // The shared clone is for jobs and leases only.
  const sync = deps.sync || (config.sync && createSync({ remote: config.sync.remote, dir: path.join(config.dataDir, 'sync'), machine: config.machine,
    primary: config.primary, scanner: path.join(config.vault, 'scripts', 'secret_scan.py'), now }));
  const memory = createMemory({ dir: localMemory, now, erase: conversation.erase });
  const index = createIndex({ vault: config.vault, dataDir: config.dataDir });
  const providers = createProviders({ config, now, fetchImpl: deps.fetchImpl, spawnImpl: deps.spawnImpl, providers: deps.providers });
  const harnesses = createHarnesses({ config, now, exec: deps.exec, find: deps.find });
  const choices = createChoices({ dataDir: config.dataDir });
  const sessions = createSessions({ gateway, now });
  const pack = createPack({ config, index, memory, conversation, now });
  const morning = createMorning({ config, providers, now });
  const learn = createLearn({ config, providers, memory, conversation, gateway, now });
  const listeners = new Set(); // push to Telegram and friends
  const buttons = new Map(); // action id -> {label, run}
  const seen = new Set(); // requestIds
  const hub = createHub({ file: config.hubFile });
  /** Saved ideas (with the projects they fit) and the hub's Ideas tab. */
  function ideas() {
    const dir = path.join(config.dataDir, 'ideas');
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {}
    const saved = names.flatMap((name) => {
      const body = name.endsWith('.md') ? fs.readFileSync(path.join(dir, name), 'utf8') : '';
      const fits = [...body.matchAll(/^Fits ([^:\n]+):/gm)].map((m) => m[1]).join(' ');
      return fits ? [{ key: name, fits, text: oneLine(body.split('\n')[0].replace(/^#+\s*/, '')) }] : [];
    });
    return [...saved, ...hub.ideas()];
  }
  const proactive = createProactive({ config, now, ideas, deliver: async (n) => {
    reply(n.text, n.actions, { proactive: true });
    notify?.({ title: 'Chief', body: cut(oneLine(n.text), 120), urgent: !!n.urgent });
  } });

  let greeting = Promise.resolve(), greetStop = new AbortController(), via = '', bot = null, stateAt = 0, jobsAt = 0, chain = Promise.resolve(), live = null, partial = null, asking = null, indexedAt = 0, media = null, reasonFor = null, using = '', closed = false;

  // ---- small helpers
  const line = (text, status = 'ok') => conversation.add('line', text, { status });
  function button(label, run) {
    const id = newId('b');
    buttons.set(id, { label, run });
    if (buttons.size > 100) buttons.delete(buttons.keys().next().value);
    return { id, label };
  }
  function reply(text, actions, extra = {}) {
    partial = null;
    const row = conversation.add('chief', text, { ...(actions?.length ? { actions } : {}), ...extra });
    // `silent`: it waits in the chat and nothing is pushed to the phone (the night review, the morning card).
    for (const hear of listeners) hear({ text: row.text, actions });
    if (!extra.silent) {
      // One chat everywhere: Telegram gets every answer, without a sound when it was asked in the app.
      if (bot && (via === 'telegram' || bot.holding())) bot.send({ text: row.text, actions, silent: via !== 'telegram' && !extra.proactive }).catch(() => {});
    }
    return row;
  }
  function queue(job, from = '') {
    chain = chain.then(async () => {
      if (closed) return;
      via = from;
      try {
        await job();
      } catch (e) {
        // Only our own plain sentences reach the chat.
        if (e.kind !== 'stopped') reply(e.kind === 'none' || e.kind === 'refused' || /^[A-Z][^\n]{0,160}\.$/.test(e.message) ? e.message : 'Something broke on my side. Try that again.');
      } finally {
        via = '';
        live = partial = null;
        conversation.touch();
      }
    });
    return chain;
  }
  function freshIndex() {
    if (now() - indexedAt < 10 * 60_000) return;
    indexedAt = now();
    try {
      index.refresh();
    } catch {
      line('Could not read your vault notes', 'error');
    }
  }
  const agentsLine = () => sessions.lines().catch(() => '');
  const meterLine = () => {
    const m = providers.ledger.meter();
    const rest = providers.status().filter((p) => p.restingUntil).map((p) => `${p.name} rests till ${clockOf(p.restingUntil, now())}`);
    const api = config.api && config.monthlyCapUsd ? `API: $${m.apiUsd} of $${config.monthlyCapUsd} this month.` : 'API: off.';
    return `Today: ${m.used.toLocaleString('en-US')} of ${m.budget.toLocaleString('en-US')} tokens (${m.percent}%). ${api}${rest.length ? ` ${rest.join(', ')}.` : ''}`;
  };

  /** One AI call with the live line, streaming and switch notes. */
  async function think(request, kind, choice) {
    const before = providers.ledger.meter().percent;
    asking = new AbortController();
    live = { verb: 'Thinking', startedAt: now() };
    conversation.touch();
    let painted = 0;
    try {
      const out = await providers.ask({ ...request, signal: asking.signal, onText: (t) => {
        partial = t;
        if (now() - painted > 100 || !t) conversation.touch(), (painted = now());
      } }, { kind, note: (n) => line(n), choice });
      using = out.model;
      const after = providers.ledger.meter().percent;
      if (before < 80 && after >= 80) line(`${after}% of today's token budget used`);
      // Claude's own "almost used up" goes through the same once-per-window notice.
      const w = providers.warning();
      if (w) await onLimits({ tools: [{ id: 'claude', state: 'low', windows: [{ name: { five_hour: '5h', seven_day: 'week' }[w.type] || 'limit', used: Math.min(99, Math.max(80, Math.round((w.used || 0) * 100))), resetsAt: w.until }] }] });
      return out;
    } finally {
      asking = null;
    }
  }

  async function onLimits(limits) {
    const tools = (Array.isArray(limits?.tools) ? limits.tools : []).filter((t) => ['claude', 'codex', 'antigravity'].includes(t?.id));
    learn.limits(limits?.tools || []);
    providers.limits(tools);
    await proactive.onLimits(tools, providers.nextAfter);
  }

  // ---- the picker
  const listHarnesses = (opts = {}) => harnesses.list({ ...opts, resting: providers.resting() });
  function choose(pick) {
    if (pick.scope === 'project' && !pick.project) throw Object.assign(new Error('Which project?'), { status: 400 });
    return choices.set(pick);
  }
  async function switchTo(sw) {
    if (sw.show) {
      const list = await listHarnesses();
      const rows = list.map((h) => `${h.name}${h.restingUntil ? ` (back at ${clockOf(h.restingUntil, now())})` : h.ready ? '' : ` (${h.why})`}: ${h.models.slice(0, 8).map((m) => m.id).join(', ') || 'no models listed'}`);
      const actions = list.filter((h) => h.ready).map((h) => button(h.name, () => (choose({ harness: h.id }), reply(`Using ${h.name} now.`))));
      actions.push(button('default order', () => (choose({ clear: true }), reply('Back to the default order.'))));
      return reply(`Now: ${describe(choices.chat())}\n${rows.join('\n')}\nSay "use <harness or model> [effort]", add "for this one" or "for <project>".`, actions);
    }
    choose(sw);
    const where = sw.scope === 'message' ? 'for your next message' : sw.scope === 'project' ? `for ${sw.project}` : 'from now on';
    if (sw.clear) return reply(`Okay, default ${where}.`);
    line(`Switched to ${describe(sw)}`);
    return reply(`Okay, ${describe(sw)} ${where}.`);
  }

  // ---- drafts
  function offer(agent, text, from) {
    const d = sessions.draft({ agent, text, from });
    reply(`Draft for ${d.name}${from ? ` (from ${from})` : ''}:\n"${d.text}"`, [
      button(`send to ${d.name}`, async () => {
        const sent = await sessions.sendDraft(d.id);
        line(`Sent to ${sent.name}`);
        reply(`Sent to ${sent.name}: "${sent.text}"`);
      }),
      button('drop it', () => (sessions.drop(d.id), reply('Dropped.'))),
    ]);
  }

  // ---- what plain code can do
  async function plain({ name, m, order }, turn, { direct }) {
    if (name === 'help') return reply(HELP), true;
    if (name === 'file') {
      // Asked for by the owner, typed, in the Telegram chat itself: nothing else ever sends a file.
      if (!direct || via !== 'telegram' || !bot) return false;
      const { findFile, meansFile } = await import('./files.mjs');
      if (!meansFile(m[1])) return false;
      const found = findFile(m[1], { folders: (await gateway?.folders?.().catch(() => [])) || [], crewDir: deps.crewDir });
      if (found.why) return reply(found.why), true;
      const sent = await bot.sendFile(found).then(() => true, () => false);
      return reply(sent ? `Sent ${found.name}.` : 'Telegram did not take that file.'), true;
    }
    if (name === 'status') return reply((await agentsLine()) || 'Nothing is running right now.'), true;
    if (name === 'brief') return reply(proactive.gone(await gateway?.state().catch(() => null), now() - 12 * 3600_000) || 'Quiet. Nothing done, broken or waiting on you.'), true;
    if (name === 'limits') {
      const usage = await gateway?.usage?.().catch(() => null);
      return reply(usage ? usageWords(usage, now()) : meterLine()), true;
    }
    if (name === 'feed') {
      const items = (await gateway?.feed?.({ limit: 5 }))?.items || [];
      return reply(items.length ? items.map((i) => `- ${cut(oneLine(i.title), 100)} (${i.by}, ${i.project})`).join('\n') : 'Nothing new in the feed.'), true;
    }
    if (name === 'less') {
      const what = proactive.less();
      return reply(what ? `Got it, less about ${what.about || what.kind} for a week.` : 'I have not pinged you about anything yet.'), true;
    }
    if (name === 'undo') {
      const u = memory.undo();
      return reply(u ? 'Undone.' : 'Nothing to undo.'), true;
    }
    if (name === 'forget') {
      const found = memory.find(m[1] || '');
      if (found) memory.forget(found.id);
      return reply(found ? 'Forgot it.' : 'I have nothing like that saved.'), true;
    }
    if (name === 'remember' || name === 'correct') {
      if (memory.paused()) return reply('Learning is paused.'), true;
      const r = memory.save({ message: conversation.all().at(-1)?.id, kind: name === 'correct' ? 'rule' : 'fact', body: name === 'correct' ? turn.text : m[1], source: 'owner' });
      if (r.result === 'duplicate') return reply(r.memory.status === 'pending' ? 'That’s waiting for your approval.' : 'Already saved.'), true;
      if (r.result !== 'saved') return reply(r.why || 'I did not save that.'), true;
      line('Saved it in your words');
      return reply('Got it. Saved. ("undo" takes it back.)'), true;
    }
    if (name === 'remind') {
      const at = remindAt(m, now());
      if (!at) return reply('I did not get that time.'), true;
      proactive.remind(at, m[6]);
      return reply(`Okay, I'll remind you at ${clockOf(at)}.`), true;
    }
    if (name === 'wake') {
      proactive.wakeFor(m[1]);
      return reply(`Okay, approvals from ${m[1]} can wake you.`), true;
    }
    if (name === 'recall' && direct) return reply(await learn.recall(m[1])), true;
    if (name === 'review') return await review(), true;
    if (name === 'open') return reply(hub.summary() || 'No open tasks on your project hub.'), true;
    if (name === 'jobs' || name === 'queue') {
      if (!sync) return reply('The shared job list needs the second computer set up first ("sync" in chief.json).'), true;
      if (name === 'jobs') {
        await sync.pull();
        const open = sync.jobs().filter((j) => j.status !== 'done');
        return reply(open.length ? open.map((j) => `- ${cut(oneLine(j.text), 100)} (${j.lease ? `${j.lease.by} has it` : 'waiting'})`).join('\n') : 'No jobs waiting.'), true;
      }
      const job = await sync.addJob(m[1]);
      line('Put it on the job list');
      return reply(`Queued: "${job.text}"`), true;
    }
    if (name === 'order') {
      const found = await sessions.find(order.who);
      if (!found.matches.length) return false; // not about an agent: just talk
      if (!found.agent) return reply(`Which one? ${found.matches.map((a) => `${a.project} (${a.tool})`).join(', ')}. Say it again with that name.`), true;
      const label = `${found.agent.project} (${found.agent.tool})`;
      if (!direct) return offer(found.agent, order.text, 'your voice note'), true;
      if (found.agent.canSend === false) return reply(`I can't message ${label} from here.`), true;
      await sessions.order(turn, found.agent, order.text);
      line(`Asked ${label}`);
      return reply(`Sent to ${label}: "${order.text}"`), true;
    }
    return false;
  }

  async function talk(turn, { data = [], job = false } = {}) {
    freshIndex();
    const built = pack.build({ message: turn.text, job, data, live: await agentsLine(), hub: hub.text(turn.text) });
    const choice = choices.take(turn.text);
    const out = await think({ system: built.system, prompt: built.prompt, bare: built.bare, outside: built.outside, tier: wantsBig(turn.text) ? 'big' : 'small' }, 'chat', choice);
    // A model may only ever PROPOSE a message.
    const proposals = [];
    const text = out.text.replace(/^[ \t>*-]*DRAFT to ([^:\n]{1,40}):[ \t]*(.+)$/gm, (_, who, body) => (proposals.push([who, body]), '')).trim();
    if (text) reply(text, undefined, { by: out.provider });
    for (const [who, body] of proposals.slice(0, 2)) {
      const found = await sessions.find(who);
      if (found.agent) offer(found.agent, body, data.length ? `${data[0].source}, check it` : 'my idea');
      else reply(`I wanted to suggest telling ${who}: "${cut(body, 300)}", but I don't see that agent.`);
    }
  }

  async function handle(text, { forwarded, voice, job }) {
    const since = job ? null : proactive.seenOwner();
    // The morning card has already told it.
    if (since && morning.at() <= since) {
      const gone = proactive.gone(await gateway?.state().catch(() => null), since);
      if (gone) reply(`While you were gone:\n${gone}`);
    }
    // Forwarded words are somebody else's: data only. No commands, no memory, no sends.
    if (forwarded) {
      const url = URL_IN.exec(text)?.[0];
      if (url) return look({ url }, '');
      conversation.add('data', text, { source: 'forwarded message' });
      return talk(ownerTurn('I forwarded you this. What is it, and does it matter to me?'), { data: [{ source: 'forwarded message', text }] });
    }
    const turn = ownerTurn(text);
    // A queued job comes out of a shared folder: it is answered like a voice note (drafts only, nothing changed).
    if (job) conversation.add('data', text, { source: 'queued job' });
    else {
      const hidden = memory.blocked(text) || /^forget\s/i.test(text);
      conversation.add('owner', hidden ? '[hidden]' : text, { typed: !hidden && !voice && !memory.paused() });
      if (bot && via !== 'telegram' && !hidden && bot.holding()) bot.mirror(text).catch(() => {});
    }
    if (reasonFor && !job && !voice) {
      reasonFor = null;
      if (learn.stopped()) return reply('Learning is paused or a plan is at its limit.');
      const saved = memory.save({ message: conversation.all().at(-1)?.id, kind: 'preference', body: text, source: 'review' });
      if (!['saved', 'duplicate'].includes(saved.result)) return reply('I didn’t save that.');
      return reply('Got it, I will remember why.');
    }
    // A voice transcript never changes settings either.
    if (!voice && !job && /^\/tour\b/i.test(text.trim())) return reply('Type /tour in the chat field or open Settings > Alfred > Show me around again.');
    const sw = !voice && !job && parseSwitch(text, await (/^(\/model|please use|use|switch to)/i.test(text) ? listHarnesses().catch(() => []) : []));
    if (sw) return switchTo(sw);
    let intent = intentOf(text);
    if (intent.name === 'talk' && sort && text.length < 120) {
      const guess = (await sort({ text }).catch(() => null))?.intent;
      if (SORTABLE.has(guess)) intent = { name: guess };
    }
    if ((voice || job) && ['remember', 'correct', 'forget', 'undo', 'wake', 'remind', 'queue', 'less', 'review'].includes(intent.name))
      return reply(`${job ? 'A queued job said' : 'I heard'}: "${text}". Type it to me if you want it done.`);
    if (intent.name !== 'talk' && (await plain(intent, turn, { direct: !voice && !job }))) return;
    const url = URL_IN.exec(text)?.[0];
    if (url) return look({ url }, text.replace(url, '').trim());
    await talk(turn, { job });
    if (!voice && !job) suggest(learn.afterChat());
  }

  // ---- send it anything
  async function look(item, comment) {
    media ??= (await import('./media/media.mjs')).createMedia({ config, transcribe, tools: deps.tools, request: deps.request, lookup: deps.lookup });
    const { verdictPrompt, checkVerdict, verdictText } = await import('./media/verdict.mjs');
    live = { verb: 'Watching', startedAt: now() };
    conversation.touch();
    await media.with(item, line, async (got) => {
      freshIndex();
      const projects = index.projects().map((p) => p.name);
      conversation.add('data', cut(got.text, 500), { source: got.source });
      if (providers.ledger.meter().percent >= 100) return reply('Today\'s token budget is used up, so I did not judge it. Ask me about it directly and I will answer.');
      const prompt = verdictPrompt(got, projects) + (comment ? `\n\nHis comment: ${mask(comment)}` : '');
      const out = await think({ system: pack.system(), prompt, outside: true, images: got.images, tier: 'big' }, 'media', choices.take(comment));
      const v = checkVerdict(out.text, projects);
      if (!v) return reply(cut(out.text, 1500));
      line(v.fits.length ? `Checked it against ${v.fits.map((f) => f.business).join(' and ')}` : 'Checked it against your projects');
      const actions = [];
      const leads = await sessions.leads().catch(() => []);
      for (const fit of v.fits) {
        const agent = leads.find((a) => a.project.toLowerCase() === fit.business.toLowerCase() && a.canSend !== false);
        if (agent) actions.push(button(`give it to ${agent.project}`, () => offer(agent, `Idea from a ${got.source}${item.url ? ` ${item.url}` : ''}: ${v.what}\nSmallest thing to try: ${v.try}`, got.source)));
      }
      actions.push(button('save idea', async () => {
        const file = path.join(mkdir(path.join(config.dataDir, 'ideas')), `${sha(v.what)}.md`);
        writeFile(file, mask(`# ${cut(v.what, 80)}\n\nSource: ${item.url || got.source}\n\n${verdictText(v)}\n`));
        const kept = locker && (await locker.put(file, { kind: 'note', name: `idea-${dayOf(now())}.md` }).then(() => true, () => false));
        reply(kept ? 'Saved the idea, and a copy in the locker.' : 'Saved the idea.');
      }));
      actions.push(button('no, because…', () => {
        reasonFor = true;
        reply('Why not? Tell me and I will remember.');
      }));
      reply(verdictText(v), actions);
    });
  }

  function suggest(pending) {
    for (const { id, kind, body } of pending) {
      if (kind !== 'skill') continue;
      reply(`Keep this recipe? ${body}`, [
        button('Keep recipe', () => reply(memory.approve(id) ? 'Kept.' : 'That suggestion is no longer available.')),
        button('Dismiss', () => {
          if (memory.list('pending').some(m => m.id === id)) memory.forget(id);
          reply('Dismissed.');
        }),
      ], { silent: true, proposal: id });
    }
  }

  async function review({ silent = false } = {}) {
    const result = await learn.review({ nightly: silent });
    if (result.pending) suggest(result.pending);
    if (!silent) reply(result.skipped ? 'Learning is paused or a plan is at its limit.' : 'Review complete.');
  }

  // ---- the shared job list: report what the other computer finished, take at most one waiting job
  async function runJobs() {
    await sync.pull();
    const file = path.join(config.dataDir, 'jobs-seen.json');
    const seenJobs = new Set(readJson(file, []));
    const mark = (id) => (seenJobs.add(id), writeJson(file, [...seenJobs].slice(-200)));
    for (const j of sync.jobs()) {
      if (j.status === 'done') {
        if (j.by === config.machine && !seenJobs.has(j.id)) mark(j.id), reply(`Your queued job is done: "${cut(oneLine(j.text), 100)}"\n${j.result || ''}`, undefined, { proactive: true });
        continue;
      }
      if (!(await sync.claim(j.id))) continue;
      line('Picked up a queued job');
      const before = conversation.all().length;
      await handle(String(j.text), { job: true });
      const said = conversation.all().slice(before).filter((r) => r.role === 'chief').map((r) => r.text).join('\n');
      mark(j.id);
      await sync.done(j.id, said);
      break;
    }
  }

  // ---- good morning
  /** Built beside the chat queue, so a slow model never holds up what he types. */
  async function greet(since) {
    const state = await gateway?.state();
    const facts = gather({ state, events: proactive.events(since), finished: hub.doneSince(since), questions: [] });
    morning.mark(facts.length > 0);
    if (!facts.length) return;
    const text = await morning.write(facts, greetStop.signal);
    if (closed) return;
    const actions = [];
    const broken = facts.find((f) => f.type === 'broken' && f.agentId);
    if (broken) actions.push(button(`ask ${broken.project} what broke`, async () => {
      const agent = (await sessions.leads()).find((a) => a.id === broken.agentId);
      if (agent) offer(agent, 'What broke, and what do you need to carry on?', 'the morning note');
      else reply('That one is not running any more.');
    }));
    reply(text, actions, { card: 'morning', silent: true });
  }

  // ---- the faces the gateway uses
  function snapshot(limit) {
    const pending = new Set(memory.list('pending').map(m => m.id));
    const rows = conversation.all().filter(r => !r.proposal || pending.has(r.proposal)).slice(-limit);
    const messages = rows.map((r) => ({ ...shown(r), ...(r.at > 0 ? { at: r.at } : {}) }));
    function shown(r) {
      if (r.role === 'line') return { id: r.id, role: 'tool', name: '', text: cut(r.text, 200), status: r.status || 'ok', ...(r.card ? { card: r.card } : {}) };
      if (r.role === 'data') return { id: r.id, role: 'tool', name: r.source, text: cut(oneLine(r.text), 200), status: 'ok' };
      const open = (r.actions || []).filter((a) => buttons.has(a.id));
      return { id: r.id, role: r.role === 'owner' ? 'you' : 'agent', text: cut(r.text, 4000), ...(r.card ? { card: r.card } : {}), ...(open.length ? { actions: open } : {}) };
    }
    if (partial) messages.push({ id: 'partial', role: 'agent', text: cut(partial, 4000) });
    const out = { agent: AGENT_ID, rev: `${conversation.rev()}.${partial?.length || 0}.${live ? 1 : 0}`, messages: messages.slice(-limit) };
    if (live) out.live = live;
    return out;
  }

  const chief = {
    id: AGENT_ID,
    memory: {
      list: memory.snapshot,
      change(input) {
        const { action, id, body, paused } = input || {};
        const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
        if (action === 'pause' && typeof paused === 'boolean') memory.pause(paused);
        else if (typeof id === 'string' && ['correct', 'forget', 'accept'].includes(action)) {
          if (action === 'correct') {
            const { result } = memory.correct(id, body);
            if (result === 'missing') fail(404, 'No such memory.');
            if (result !== 'saved') fail(400, 'Unsafe, duplicate or forgotten text.');
          } else if (!(action === 'forget' ? memory.forget(id) : memory.approve(id))) fail(404, 'No matching memory.');
        } else fail(400, 'Invalid memory action.');
        conversation.touch();
        return memory.snapshot();
      },
    },
    /** Same shape as GET /v1/chat. */
    async chat({ limit, since, wait = 0, signal } = {}) {
      const n = Math.min(Math.max(Math.trunc(Number(limit)) || 30, 1), 100);
      if (since && snapshot(n).rev === since && wait > 0 && !signal?.aborted) {
        await new Promise((resolve) => {
          const done = () => (clearTimeout(timer), off(), signal?.removeEventListener('abort', done), resolve());
          const timer = setTimeout(done, wait);
          const off = conversation.onChange(done);
          signal?.addEventListener('abort', done);
        });
      }
      return snapshot(n);
    },
    /** The pinned entry for State.agents. */
    agent() {
      const c = choices.chat();
      return { id: AGENT_ID, kind: 'other', tool: 'Chief', title: 'Chief', doing: live?.verb || '', project: 'Chief', machine: config.machine,
        state: live ? 'working' : 'idle', at: conversation.all().at(-1)?.at || 0, canSend: true, canStop: !!asking, pinned: true,
        model: c.model || (c.harness ? NAMES[c.harness] : using || undefined), harness: c.harness, ...(c.effort ? { effort: c.effort } : {}) };
    },
    /** The owner's message. `forwarded` for anything they passed on, `voice` for a transcript. Answers come through chat(). */
    async send({ text, requestId, forwarded = false, voice = false, via: from = '' } = {}) {
      text = typeof text === 'string' ? text.replace(/\0/g, '').trim() : '';
      if (!text) throw Object.assign(new Error('Say something first.'), { status: 400 });
      if (text.length > MAX_TEXT) throw Object.assign(new Error('That message is too long.'), { status: 413 });
      if (requestId) {
        if (seen.has(requestId)) return { ok: true };
        seen.add(requestId);
        if (seen.size > 500) seen.delete(seen.values().next().value);
      }
      queue(() => handle(text, { forwarded, voice }), from);
      return { ok: true };
    },
    /** A link, or a file the gateway holds. The caller may delete the file once idle() resolves. */
    async media({ url, file, type, text = '', forwarded = false, voice = false, via: from = '' } = {}) {
      if (!url && !(file && fs.existsSync(file))) throw Object.assign(new Error('There is nothing to look at.'), { status: 400 });
      // The owner's own voice note is a message, but a transcript is never acted on directly.
      if (file && voice && !forwarded && transcribe) {
        const words = await transcribe(file).catch(() => '');
        return words ? chief.send({ text: words, voice: true, via: from }) : (queue(() => reply('I could not hear that one.'), from), { ok: true });
      }
      queue(() => look(url ? { url } : { file, type }, forwarded ? '' : text || ''), from);
      return { ok: true };
    },
    journal(limit = 50) {
      return conversation.all().filter((r) => r.role === 'line').slice(-limit).map((r) => ({ id: r.id, at: r.at, text: r.text, status: r.status }));
    },
    actions: {
      /** A button was pressed by the owner. Each works once. */
      async run(id, { via: from = '' } = {}) {
        const b = buttons.get(id);
        if (!b) throw Object.assign(new Error('That button is not there any more.'), { status: 404 });
        buttons.delete(id);
        await queue(b.run, from);
        return { ok: true };
      },
    },
    /** For GET /v1/harnesses. */
    listHarnesses,
    /** The picker: {harness?, model?, effort?, scope: 'message'|'chat'|'project', project?, clear?}. */
    config: choose,
    projectChoice: (name) => choices.project(name),
    stop() {
      asking?.abort();
      return { ok: true };
    },
    met(lineText) {
      if (typeof lineText !== 'string' || !lineText.trim()) return false;
      if (conversation.all().some((r) => r.card === 'met')) return false;
      conversation.add('line', lineText.trim(), { card: 'met' });
      return true;
    },
    meter: () => providers.ledger.meter(),
    status: () => providers.status(),
    onReply(hear) {
      listeners.add(hear);
      return () => listeners.delete(hear);
    },
    /** Call on a phone's or watch's state or chat request. Cheap; returns at once. Once a day it writes the morning card. */
    hello() {
      const ownerAt = proactive.ownerAt();
      if (closed || greeting.busy || !morning.due(ownerAt)) return;
      greeting = greet(morning.since(ownerAt)).catch(() => {}).finally(() => (greeting = Promise.resolve()));
      greeting.busy = true;
    },
    /** The gateway's Limits (docs/DESIGN.md): says it at 80% and at out, and skips a harness that is out. */
    onLimits,
    /** Feed with each new gateway State. Plain code only. */
    onState(state) {
      stateAt = now();
      return proactive.onState(state);
    },
    /** Call about once a minute. Reminders, queued jobs, and one local review a night. */
    async tick() {
      await proactive.tick();
      // Nobody feeding onState: look at the agents now and then (not every minute, that would keep the gateway busy).
      if (gateway && now() - stateAt >= 10 * 60_000) {
        stateAt = now();
        const state = await gateway.state().catch(() => null);
        if (state) await proactive.onState(state);
      }
      if (sync && now() - jobsAt >= 2 * 60_000) {
        jobsAt = now();
        await queue(runJobs);
      }
      if (learn.due()) await queue(() => review({ silent: true }));
    },
    idle: () => Promise.all([chain, greeting]),
    close() {
      closed = true;
      greetStop.abort();
      bot?.stop();
      asking?.abort();
      index.close();
    },
  };
  /** The bot from Settings > Telegram, or none. chief.json's own entry still works (deps.telegram === false turns it off). */
  chief.useTelegram = (telegram) => {
    bot?.stop();
    bot = telegram && !closed ? createTelegram({ config: { telegram }, chief, now, fetchImpl: deps.telegramFetch, lease: sync ? (name, ms) => sync.lease(name, ms) : null }) : null;
    bot?.start();
  };
  if (config.telegram && deps.telegram !== false) chief.useTelegram(config.telegram);
  return chief;
}
