import test from 'node:test';
import assert from 'node:assert/strict';
import { chatChoices, chatChoice } from '../../web/accounts.mjs';

const agent = { id: 'a', kind: 'claude' };
test('chat choices stay with this agent and tool', () => {
  const accounts = [{tool:'claude', id:'one', signedIn:false}, {tool:'codex', id:'two'}];
  const defaults = {byAgent:{'claude:a':'one'}, chats:{'claude:b':'other'}};
  const {options, value} = chatChoices({accounts, defaults}, agent);
  assert.equal(value, 'one');
  assert.deepEqual(options.map(([id]) => id), ['', 'auto', 'one']);
  assert.ok(options[2][2]);
  assert.equal(chatChoices({accounts, defaults:{chats:{'claude:a':'auto'}}},agent).value, 'auto');
});
test('clearing a chat choice leaves project and global defaults alone', () => {
  for (const account of [null, 'auto', 'one'])
    assert.deepEqual(chatChoice(agent, account || ''), {do:'default', tool:'claude', chat:'a', account, useAll: account === 'auto'});
});

import { choicesByAgent } from '../../gateway/projects/chat-defaults.mjs';
test('saved session choices appear under the current public ID only', () => {
  const sessions = [{sessionId:'s', agentId:'a', tool:'claude'}, {agentId:'b', tool:'codex'}];
  const defaults = {byAgent: choicesByAgent({'claude:s':'one','codex:s':'other','codex:b':'auto'}, sessions, x => x)};
  assert.deepEqual(defaults.byAgent, {'claude:a':'one','codex:b':'auto'});
  assert.equal(chatChoices({accounts:[],defaults},agent).value,'one');
});
