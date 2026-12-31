// Harnesses, models, efforts and what gets launched with what flags.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createProjects } from '../index.mjs';
import { plainArgs, resumeArgv } from '../launch.mjs';
import { crew, crewRefs, says, scenario as it, world, worktrees } from './helpers.mjs';

const main = (w) => w.refs().split('\n').find((l) => l.startsWith('refs/heads/main'));
/** Everything about the owner's checkout that a move must leave alone. */
const snapshot = (w, repo) => [w.git(repo, 'rev-parse', 'HEAD'), w.git(repo, 'branch', '--show-current'), w.git(repo, 'status', '--porcelain'),
  w.git(repo, 'diff', '--cached'), fs.readFileSync(path.join(repo, 'app.js'), 'utf8')].join('\n--\n');

describe('picker', { concurrency: 3 }, () => {
  it('a harness, model or effort that is not on the list never reaches a command line', async (w, c) => {
    const id = await c.projectId();
    for (const [n, bad] of [{ model: '--yolo' }, { model: 'made-up' }, { effort: 'ultra-max' }, { harness: 'antigravity' }, { harness: 'api' }].entries()) {
      const job = await c.done(c.projects.start({ id, place: 'mac', harness: 'claude', task: 't', requestId: `bad-choice-${n}`, ...bad }));
      assert.equal(job.state, 'failed', JSON.stringify(bad));
    }
    assert.equal(w.calls('claude').filter((x) => x.args[0] === '-p').length, 0);
    assert.equal(worktrees(w, c.mac).length, 0);
  });

  it('Orca is not used to start an agent unless asked: its own permission setting may be full access', async (w, c) => {
    w.flag('orca-on');
    const job = await c.done(c.projects.start({ id: await c.projectId(), place: 'mac', harness: 'claude', task: 'go', requestId: 'no-orca-1' }));
    assert.equal(job.state, 'done', says(job));
    assert.equal(w.calls('orca').filter((x) => ['create', 'launch'].includes(x.args[1])).length, 0);
    assert.ok(w.calls('claude').some((x) => x.args.includes('acceptEdits')));
  });

  test('no start or resume ever asks for a full bypass', () => {
    for (const harness of ['claude', 'codex', 'antigravity']) {
      const args = [...plainArgs({ harness, prompt: 'p', sessionId: 's' }), ...resumeArgv({ harness, sessionId: 's', text: 't' })].join(' ');
      assert.doesNotMatch(args, /dangerously|bypass|danger-full-access|yolo|full-auto/i, harness);
    }
    assert.match(plainArgs({ harness: 'claude', prompt: 'p', sessionId: 's' }).join(' '), /--permission-mode acceptEdits/);
    assert.match(plainArgs({ harness: 'codex', prompt: 'p' }).join(' '), /workspace-write/);
    assert.match(plainArgs({ harness: 'antigravity', prompt: 'p' }).join(' '), /accept-edits --sandbox/);
  });

  test('when asked for, Orca makes the worktree and starts the agent', async () => {
    const w = world();
    const c = crew(w, { extra: { orcaStarts: true } });
    try {
      w.flag('orca-on');
    const id = await c.projectId();
    const { harnesses } = await c.projects.harnesses('mac');
    assert.deepEqual(harnesses[0].models, [{ id: 'claude-opus-9', name: 'Opus 9', efforts: ['high', 'max'], effort: 'high' }]);
    const job = await c.done(c.projects.start({ id, place: 'mac', harness: 'claude', effort: 'max', task: 'go', requestId: 'orca-start-1' }));
    assert.equal(job.state, 'done', says(job));
    const made = w.calls('orca').find((x) => x.args[1] === 'create').args;
    assert.ok(made.includes('--model=claude-opus-9') && made.includes('--effort=max') && made.includes('--setup=skip'));
    assert.match(made.find((a) => a.startsWith('--branch=')), /^--branch=crew\/go-/);
    } finally {
      w.clean();
    }
  });

  it('harnesses: efforts sit on the model; config applies on resume or hands off', async (w, c) => {
    const first = await c.projects.harnesses('mac');
    assert.deepEqual(first, { harnesses: [], looking: true });
    let got = first;
    for (let i = 0; i < 100 && got.looking; i++) {
      await new Promise((r) => setTimeout(r, 25));
      got = await c.projects.harnesses('mac');
    }
    assert.equal(got.looking, undefined);
    const { harnesses } = got;
    assert.deepEqual(harnesses.map((h) => [h.id, h.ready]), [['claude', true], ['codex', true], ['antigravity', false]]);
    assert.deepEqual(harnesses[1].models, [{ id: 'gpt-x', name: 'GPT X', efforts: ['low', 'medium'], effort: 'medium' }]);
    assert.deepEqual((await c.projects.harnesses('windows')).harnesses[1].models, harnesses[1].models);

    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, tool: 'Codex', state: 'done' });
    await assert.rejects(c.projects.setSessionConfig({ agent: 'm1', effort: 'low' }), /cannot change model from here/);
    c.mac.sessions[0].resumeFlags = true;
    await assert.rejects(c.projects.setSessionConfig({ agent: 'm1', effort: 'max' }), /does not offer that effort/);
    assert.deepEqual(await c.projects.setSessionConfig({ agent: 'm1', model: 'gpt-x', effort: 'low' }), { ok: true });
    const chat = ['--model=gpt-x', '-c', 'model_reasoning_effort="low"'];
    assert.deepEqual(await c.projects.resumeArgs('m1', 'Codex'), chat);

    // The gateway's send: with a choice made, the message goes through the CLI with it.
    const message = { sessionId: 'm1', tool: 'Codex', cwd: c.mac.repo, text: '-rf is a message' };
    assert.equal(await c.projects.send({ ...message, sessionId: 'nobody' }), false);
    assert.equal(await c.projects.send(message), true);
    const sent = w.calls('codex').find((x) => x.args[1] === 'resume').args;
    assert.deepEqual(sent.slice(-5), [...chat, 'm1', '\u200B-rf is a message']);
    await c.projects.setSessionConfig({ agent: 'm1', effort: 'medium', scope: 'message' });
    assert.match((await c.projects.resumeArgs('m1', 'Codex')).at(-1), /medium/);
    assert.deepEqual(await c.projects.resumeArgs('m1', 'Codex'), chat);

    await assert.rejects(c.projects.setSessionConfig({ agent: 'm1', harness: 'api' }), /only for Chief/);
    const reply = await c.projects.setSessionConfig({ agent: 'm1', harness: 'claude', model: 'sonnet' });
    assert.equal(reply.ok, true);

    // On the PC the helper keeps the choice itself.
    c.win.sessions.push({ id: 'w1', cwd: c.win.repo, at: 1, tool: 'Claude Code', state: 'done' });
    assert.deepEqual(await c.projects.setSessionConfig({ agent: 'w-w1', model: 'opus', effort: 'low' }), { ok: true });
    assert.deepEqual(c.pc.sent.at(-1), { command: 'session-config', fields: { session: 'w1', scope: 'chat', model: 'opus', effort: 'low' } });
    assert.equal(w.refs().includes('crew/'), false); // same machine: nothing needs to leave it
    assert.ok(w.calls('claude').find((x) => x.args[0] === '-p').args.includes('--model=sonnet'));
  });
});

describe('a move keeps the model and effort', { concurrency: 3 }, () => {
  const ran = (w) => w.calls('claude').filter((x) => x.args[0] === '-p').map((x) => x.args.filter((a) => /^--(model|effort)=/.test(a)).join(' '));

  it('from the start record, to the other machine', async (w, c) => {
    await c.done(c.projects.start({ id: await c.projectId(), place: 'mac', harness: 'claude', model: 'haiku', effort: 'low', task: 'go', requestId: 'keep-start-1' }));
    const [dir] = worktrees(w, c.mac);
    c.mac.sessions.push({ id: 'm1', cwd: dir, at: 1, tool: 'Claude Code', state: 'done' });
    const job = await c.done(c.projects.move({ agent: 'm1', place: 'windows', requestId: 'keep-move-1' }));
    assert.equal(job.state, 'done', says(job));
    assert.deepEqual(ran(w), ['--model=haiku --effort=low', '--model=haiku --effort=low']);
    assert.doesNotMatch(says(job), /default/);
  });

  it('from the transcript, where a full model name means its alias', async (w, c) => {
    const file = path.join(c.mac.home, 's.jsonl');
    fs.writeFileSync(file, `{"cwd":${JSON.stringify(c.mac.repo)}}\n{"message":{"model":"claude-sonnet-5-5"}}\n{"message":{"model":"<synthetic>"}}\n`);
    c.mac.sessions.push({ id: 'm1', file, at: 1, tool: 'Claude Code', state: 'done' });
    const job = await c.done(c.projects.move({ agent: 'm1', place: 'windows', requestId: 'keep-move-2' }));
    assert.equal(job.state, 'done', says(job));
    assert.deepEqual(ran(w), ['--model=sonnet']);
  });

  it('or its default, said in the job, when the other machine does not have it', async (w, c) => {
    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, tool: 'Claude Code', state: 'done', model: 'claude-gone-1' });
    const job = await c.done(c.projects.move({ agent: 'm1', place: 'windows', requestId: 'keep-move-3' }));
    assert.equal(job.state, 'done', says(job));
    assert.match(says(job), /Desk PC does not offer that model; using its default/);
    assert.deepEqual(ran(w), ['']);
  });
});
