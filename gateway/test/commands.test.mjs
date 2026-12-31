import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCommands } from '../commands.mjs';
import { resumeArgv } from '../projects/launch.mjs';
import { createFollower } from '../transcripts.mjs';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-slash-'));
const file = (p, text) => (fs.mkdirSync(path.dirname(p), { recursive: true }), fs.writeFileSync(p, text));

test('commands: what the tool reports, with words from its files, and nothing that changes a permission', async () => {
  const home = temp();
  try {
    const project = path.join(home, 'proj');
    file(path.join(home, '.claude', 'skills', 'polish', 'SKILL.md'), '---\nname: polish\ndescription: Make it shine\n---\n');
    file(path.join(project, '.claude', 'commands', 'ship.md'), '---\ndescription: Ship it\nargument-hint: "[tag]"\n---\nDo it.');
    file(path.join(home, '.config', 'opencode', 'command', 'tidy.md'), 'Tidy the code.');
    const cli = path.join(home, 'claude');
    fs.writeFileSync(cli, `#!/bin/sh\necho '{"type":"system","subtype":"init","slash_commands":["compact","goal","polish","ship","clear","permissions","x:deploy","color"],"terminal_slash_commands":["color"]}'\nsleep 5\n`, { mode: 0o755 });
    const { list } = createCommands({ home, env: { PATH: '/usr/bin:/bin' }, command: cli });
    const claude = await list({ harness: 'claude', cwd: project });
    assert.deepEqual(claude.commands.map((c) => [c.name, c.source]), [['compact', 'built in'], ['goal', 'built in'], ['polish', 'skill'], ['ship', 'project'], ['x:deploy', 'plugin']]);
    assert.deepEqual(claude.commands[3], { name: 'ship', about: 'Ship it', hint: '[tag]', source: 'project' });
    assert.equal(claude.note, undefined);

    // The tool cannot be asked: the files and the usual built in ones.
    const offline = await createCommands({ home, env: {}, bins: [] }).list({ harness: 'claude', cwd: project });
    assert.ok(['compact', 'goal', 'ship', 'polish'].every((n) => offline.commands.some((c) => c.name === n)));
    const open = await list({ harness: 'opencode', cwd: project });
    assert.deepEqual(open.commands.map((c) => c.name), ['init', 'review', 'tidy']);
    assert.match(open.note, /room/);
    const codex = await list({ harness: 'codex', cwd: project });
    assert.deepEqual([codex.commands, /own window/.test(codex.note)], [[], true]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a command is run by name, and shows in the chat as typed', () => {
  assert.deepEqual(resumeArgv({ harness: 'opencode', sessionId: 's', text: '/tidy the tests' }).slice(0, 6), ['run', 'the tests', '--command', 'tidy', '--session', 's']);
  assert.equal(resumeArgv({ harness: 'opencode', sessionId: 's', text: '/Users/x/file is broken' })[1], '/Users/x/file is broken');
  assert.equal(resumeArgv({ harness: 'claude', sessionId: 's', text: '/goal tests pass' })[1], '/goal tests pass');
  const dir = temp();
  try {
    const f = path.join(dir, 'c.jsonl');
    const you = (uuid, content) => JSON.stringify({ type: 'user', uuid, message: { content } });
    fs.writeFileSync(f, `${you('u1', '<command-message>goal</command-message>\n<command-name>/goal</command-name>\n<command-args>tests pass</command-args>')}\n${you('u2', '<command-name>/context</command-name>')}\n`);
    assert.deepEqual(createFollower()(f).state.rows.map((r) => r.text), ['/goal tests pass']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
