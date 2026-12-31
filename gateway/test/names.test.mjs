import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { until, world } from './helpers.mjs';

test('state: a chat in a worktree Crew made belongs to its project, and its model has a readable name', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const tree = (name, leaf) => path.join(w.home, '.crew', 'worktrees', name, leaf);
    // One made by Orca for Crew lives elsewhere and is known from Crew's record of it.
    const theirs = path.join(w.dir, 'orca', 'crew-fix-the-thing');
    fs.mkdirSync(theirs, { recursive: true });
    fs.writeFileSync(path.join(theirs, '.git'), `gitdir: ${w.dir}/code/sundial/.git/worktrees/crew-fix-the-thing\n`);
    fs.mkdirSync(path.join(w.app.config.dir, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(w.app.config.dir, 'projects', 'worktrees.json'), JSON.stringify({ [theirs]: { at: 1 }, [tree('gone-repo-0a1b2c3d', 'old-branch')]: { at: 1 } }));
    const base = w.deck.data.sessions[0];
    const add = (id, o) => w.deck.data.sessions.push({ ...base, id, title: id, at: Date.now() - 1000, question: null, ...o });
    add('made-here', { cwd: tree('phone-deck-c1ca537f', 'this-is-a-test-ce21fd'), project: 'this-is-a-test-ce21fd', model: 'claude-opus-5-5' });
    add('made-by-orca', { cwd: theirs, project: 'crew-fix-the-thing', model: 'opus' });
    add('no-folder-given', { cwd: undefined, project: 'old-branch', model: 'gpt-6.2-sol' });
    add('plain', { cwd: '/x/y/other', project: 'other', model: undefined });
    const agents = await until(async () => {
      const all = (await w.state()).agents;
      return all.some((a) => a.title === 'plain') && all;
    });
    const by = (title) => agents.find((a) => a.title === title);
    assert.deepEqual([by('made-here').project, by('made-here').model, by('made-here').modelName], ['phone-deck', 'claude-opus-5-5', 'Opus 5.5']);
    assert.deepEqual([by('made-by-orca').project, by('made-by-orca').modelName], ['sundial', 'Opus']);
    assert.deepEqual([by('no-folder-given').project, by('no-folder-given').modelName], ['gone-repo', 'GPT-6.2 Sol']);
    assert.deepEqual([by('plain').project, 'modelName' in by('plain')], ['other', false]);
  } finally {
    await w.close();
  }
});
