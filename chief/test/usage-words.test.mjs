import assert from 'node:assert/strict';
import test from 'node:test';
import { intentOf } from '../intents.mjs';
import { usageWords } from '../usage-words.mjs';

const now = new Date(2026, 11, 31, 19, 30).getTime(), h = 3600_000;
test('every account with its hours and its week, what is left and when it is new', () => {
  const text = usageWords({
    tools: [{ id: 'claude', windows: [{ name: '5h', used: 5, resetsAt: now + 4 * h }, { name: 'week', used: 99, resetsAt: now + 84 * h }], asOf: now },
      { id: 'codex', windows: [{ name: '5h', used: 100 }] },
      { id: 'antigravity', windows: [{ name: '5h', used: 92.4, resetsAt: now + h }, { name: 'week other', used: 100, resetsAt: now + 90 * h }], asOf: now - 2 * h }],
    accounts: [{ tool: 'codex', label: 'one', windows: [{ name: '5h', used: 100, resetsAt: now + h / 2 }], asOf: now }, { tool: 'codex', label: 'two', windows: [{ name: '5h', used: 90, resetsAt: now - h }], asOf: now }, { tool: 'codex', label: 'three', signedIn: false, windows: [] }],
  }, now);
  assert.match(text, /\*\*Claude\*\*\n- 5 hours: \*\*95% left\*\*, new 23:30\n- Week: \*\*1% left\*\*, new Mon 07:30/);
  assert.match(text, /\*\*Codex, one\*\*\n- 5 hours: \*\*empty\*\*, back 20:00/);
  assert.match(text, /\*\*Codex, two\*\*\n- 5 hours: \*\*100% left\*\*(\n|$)/); // that window is over
  assert.match(text, /\*\*Codex, three\*\*\n- signed out/);
  assert.match(text, /\*\*Antigravity\*\* \(seen 17:30\)\n- 5 hours, Gemini: \*\*8% left\*\*, new 20:30\n- Week, other models: \*\*empty\*\*/);
  assert.equal(text.match(/\*\*Codex/g).length, 3); // not a fourth time from the tool
  assert.doesNotMatch(text, /OpenCode|NaN|undefined/);
});
test('the ways people ask', () => {
  for (const q of ['usage', '/usage'.slice(1), 'limits', 'how much is left', 'how much claude do i have left', 'how much usage do i have']) assert.equal(intentOf(q).name, 'limits', q);
  for (const q of ['how much is the shop page', 'what is left to do']) assert.notEqual(intentOf(q).name, 'limits', q);
});
