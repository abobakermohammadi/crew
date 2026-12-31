import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMachine } from '../projects/machine.mjs';
import { argvFor } from '../../windows/send.mjs';
import { createRuns } from '../projects/runs.mjs';
import { modeFlags } from '../projects/modes.mjs';
import { world } from './helpers.mjs';

test('a chat started with full access keeps it, until the owner says otherwise; never for another chat', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-full-'));
  try {
    const runs = createRuns(path.join(dir, 'projects', 'runs'));
    runs.create({ harness: 'claude', sessionId: 'a', cwd: dir, mode: 'full', title: 'x' });
    runs.create({ harness: 'claude', sessionId: 'b', cwd: dir, mode: 'edits', title: 'y' });
    const machine = createMachine({ home: dir, env: {}, dir, sessions: async () => [] });
    assert.deepEqual(['a', 'b', 'c', undefined].map(machine.modeFor), ['full', undefined, undefined, undefined]);
    assert.throws(() => machine.checkMode('claude', 'full'), { code: 'confirm_full' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a follow-up on the PC carries the mode to the tool', () => {
  const claude = argvFor('Claude Code', 's1', 'hi', modeFlags('claude', 'full'));
  assert.ok(claude.join(' ').includes('--permission-mode bypassPermissions'));
  const codex = argvFor('Codex', 's1', 'hi', modeFlags('codex', 'full'));
  assert.deepEqual(codex.filter((a) => a.startsWith('sandbox_mode')), ['sandbox_mode="danger-full-access"']);
  assert.deepEqual(argvFor('Codex', 's1', 'hi').filter((a) => a.startsWith('sandbox_mode')), ['sandbox_mode="workspace-write"']);
});

test('the list says which chats run without questions', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    fs.mkdirSync(path.join(w.env.CREW_CONFIG_DIR, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(w.env.CREW_CONFIG_DIR, 'projects', 'resume.json'), JSON.stringify({ 'mode:s1': { mode: 'full' }, 'mode:s2': { mode: 'edits' } }));
    await w.agent('Fix the login page');
    const agents = (await w.state()).agents;
    assert.deepEqual(agents.filter((a) => a.mode).map((a) => [a.title, a.mode]), [['Fix the login page', 'full']]);
  } finally {
    await w.close();
  }
});
