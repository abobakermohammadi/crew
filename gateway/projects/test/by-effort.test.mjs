import assert from 'node:assert/strict';
import test from 'node:test';
import { byEffort, carry, choiceArgs, pick } from '../harnesses.mjs';

const models = byEffort([['gemini-4-neon-high', 'Gemini Neon (High)'], ['gemini-4-neon-low', 'Gemini Neon (Low)'], ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'], ['claude-opus-5-5-medium', 'Claude Opus 5.5 (Medium)']]);
const all = [{ id: 'antigravity', name: 'Antigravity', ready: true, models }];

test('one model with its efforts, the real id at the launch', () => {
  assert.deepEqual(models.map((m) => [m.id, m.name, m.efforts, m.effort, m.isDefault]), [
    ['gemini-4-neon', 'Gemini Neon', ['low', 'high'], 'high', true],
    ['gemini-pro-orchestrator', 'Orchestrator (Carbon)', [], undefined, false],
    ['claude-opus-5-5', 'Claude Opus 5.5', ['medium'], 'medium', false],
  ]);
  const go = (c) => { const p = pick(all, { harness: 'antigravity', ...c }); return p.why ? 'no' : choiceArgs('antigravity', p).join(' '); };
  assert.equal(go({ model: 'gemini-4-neon', effort: 'low' }), '--model=gemini-4-neon-low');
  assert.equal(go({ model: 'gemini-4-neon' }), '--model=gemini-4-neon-high');
  assert.equal(go({ model: 'gemini-4-neon-low' }), '--model=gemini-4-neon-low'); // a choice saved before
  assert.equal(go({ model: 'gemini-4-neon-low', effort: 'high' }), '--model=gemini-4-neon-high');
  assert.equal(go({ model: 'gemini-pro-orchestrator' }), '--model=gemini-pro-orchestrator');
  assert.equal(go({ model: 'gemini-4-neon', effort: 'max' }), 'no');
  assert.equal(go({ model: 'gemini-4-neon', effort: 'constructor' }), 'no');
  assert.equal(go({ effort: 'low' }), '--model=gemini-4-neon-low');
  assert.equal(go({}), '');
  assert.deepEqual(carry(all, 'antigravity', { model: 'gemini-4-neon-low' }), { model: 'gemini-4-neon-low', missing: [] });
});
