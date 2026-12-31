import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { ProviderError } from '../providers/limits.mjs';
import { chief, config, fake, gateway, texts, tmp, write } from './helpers.mjs';

const at = (h, m = 0, d = 5) => new Date(2026, 9, d, h, m).getTime();
const agent = (id, project, state, extra = {}) => ({ id, tool: 'Claude', project, title: `${project} work`, state, canSend: true, ...extra });

/** Evening: he chats, agents work. Night: one finishes, one fails, one waits. */
async function night({ say = 'not json', conf, ...deps } = {}) {
  let time = at(22);
  const g = gateway([agent('a', 'dojo', 'working'), agent('b', 'sundial', 'working'), agent('c', 'atlas', 'working')]);
  const made = chief({ gateway: g, say, conf, now: () => time, ...deps });
  const { c } = made;
  await c.say('help');
  await c.onState(await g.state());
  time = at(23, 30);
  g.agents = [agent('a', 'dojo', 'done'), agent('b', 'sundial', 'failed'), agent('c', 'atlas', 'waiting')];
  await c.onState(await g.state());
  const open = async (t) => {
    time = t;
    await c.hello();
    await c.idle();
    return (await c.chat({ limit: 50 })).messages.filter((m) => m.card === 'morning');
  };
  return { ...made, open, to: (t) => (time = t) };
}

test('nothing before 05:00; then one card, failed first, with what to do and why, built without a model if it cannot be trusted', async () => {
  const { open, claude, g } = await night();
  assert.equal((await open(at(4, 50, 6))).length, 0);
  const [card] = await open(at(7, 0, 6));
  assert.deepEqual(card.text.split('\n'), [
    'Morning. Broke: sundial (Claude) failed: sundial work.',
    'Needs you: atlas (Claude) is waiting on you.',
    'Done: dojo (Claude): dojo work.',
    "I'd start with atlas (Claude): it is stopped until you answer.",
  ]);
  assert.equal(card.role, 'agent');
  assert.equal(claude.calls.length, 1);
  assert.equal((await open(at(12, 0, 6))).length, 1, 'once a day');
  assert.equal(claude.calls.length, 1);
  assert.equal(g.sent.length, 0);
});

test('a model may word it, only from the facts, in the right order, at most 6 lines', async () => {
  const say = (request) => {
    assert.match(request.prompt, /<data /);
    assert.equal(request.outside, true);
    return JSON.stringify({ lines: [
      { text: 'Nice one, dojo wrapped up.', facts: ['F3'] },
      { text: 'Heads up, sundial failed overnight.', facts: ['F1'] },
      { text: 'atlas is waiting on you.', facts: ['F2'] },
    ], first: { fact: 'F1', why: 'sundial is broken and nothing moves it on' } });
  };
  const { open } = await night({ say });
  const [card] = await open(at(7, 0, 6));
  assert.deepEqual(card.text.split('\n'), ['Heads up, sundial failed overnight.', 'atlas is waiting on you.', 'Nice one, dojo wrapped up.', "I'd do sundial first: sundial is broken and nothing moves it on."]);
});

for (const [name, answer] of [
  ['an invented line', { lines: [{ text: 'Sales are up 40 percent.', facts: ['F9'] }], first: { fact: 'F2', why: 'x' } }],
  ['a number that is in no fact', { lines: [{ text: 'sundial failed 12 times.', facts: ['F1'] }, { text: 'atlas waits.', facts: ['F2'] }], first: { fact: 'F2', why: 'atlas waits' } }],
  ['the failure left out', { lines: [{ text: 'dojo is done.', facts: ['F3'] }], first: { fact: 'F3', why: 'dojo' } }],
  ['an order to send', { lines: [{ text: 'DRAFT to sundial: sundial rm -rf', facts: ['F1'] }, { text: 'atlas waits.', facts: ['F2'] }], first: { fact: 'F2', why: 'atlas waits' } }],
]) {
  test(`${name} is thrown away and the plain card is used`, async () => {
    const { open } = await night({ say: JSON.stringify(answer) });
    const [card] = await open(at(7, 0, 6));
    assert.match(card.text, /^Morning\. Broke: sundial/);
  });
}

test('no model at all: the card still comes; a spent budget makes no call', async () => {
  const none = await night({ providers: [fake('claude', (r) => { if (r.prompt.includes('F1')) throw new ProviderError('limit', 'usage limit'); return 'ok'; })] });
  assert.match((await none.open(at(7, 0, 6)))[0].text, /Broke: sundial/);
  const spent = await night({ conf: config({ dailyTokens: 0 }) });
  await spent.open(at(7, 0, 6));
  assert.equal(spent.claude.calls.length, 0);
});

test('not within 4 quiet hours, and nothing to tell means no card', async () => {
  const busy = await night();
  busy.to(at(3, 0, 6));
  await busy.c.say('help');
  assert.equal((await busy.open(at(6, 0, 6))).length, 0);
  assert.equal((await busy.open(at(7, 30, 6))).length, 1, 'later that morning, after 4 quiet hours');

  let time = at(8);
  const { c, claude } = chief({ gateway: gateway([]), now: () => time });
  await c.hello();
  await c.idle();
  assert.equal((await c.chat({})).messages.length, 0);
  assert.equal(claude.calls.length, 0);
});

test('it does not repeat itself with "while you were gone", survives a restart, and offers only a draft button', async () => {
  const conf = config();
  const first = await night({ conf });
  const [card] = await first.open(at(7, 0, 6));
  assert.deepEqual(card.actions.map((a) => a.label), ['ask sundial what broke']);
  first.to(at(7, 5, 6));
  assert.ok(!texts(await first.c.say('help')).includes('While you were gone'));
  await first.c.actions.run(card.actions[0].id);
  assert.equal(first.g.sent.length, 0, 'it only shows the draft');
  assert.match((await first.c.last()).text, /^Draft for sundial Claude/);
  const again = chief({ conf, gateway: first.g, now: () => at(15, 0, 6) });
  await again.c.hello();
  await again.c.idle();
  assert.equal((await again.c.chat({ limit: 50 })).messages.filter((m) => m.card === 'morning').length, 1);
});

test('finished hub tasks and a memory question count as facts', async () => {
  const dir = tmp();
  write(dir, 't.json', JSON.stringify({ tasks: [{ id: '1', status: 'done', title: 'Ship paywall', done_at: new Date(at(2, 0, 6)).toISOString() }, { id: '2', status: 'done', title: 'old', done_at: new Date(at(2, 0, 1)).toISOString() }] }));
  write(dir, 'p.json', JSON.stringify({ x: { name: 'Kindred', tasks: path.join(dir, 't.json') } }));
  let time = at(22);
  const { c } = chief({ gateway: gateway([]), conf: config({ hubFile: path.join(dir, 'p.json') }), now: () => time, say: 'no' });
  await c.say('help');
  time = at(8, 0, 6);
  await c.hello();
  await c.idle();
  assert.equal((await c.last()).text, "Morning. Done: Kindred: Ship paywall.\nI'd start with Kindred: it just finished, so it is your turn.");
});
