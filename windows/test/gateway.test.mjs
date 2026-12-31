// The helper against the gateway's own code, started here on localhost with its test fakes (no real Phone Deck,
// Orca or agent). Skipped when this folder was copied away from the repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHelper } from '../helper.mjs';

const helpers = new URL('../../gateway/test/helpers.mjs', import.meta.url);

test('end to end: a PC session shows on the phone, its chat opens and a message reaches the CLI', { skip: !fs.existsSync(helpers) }, async () => {
  const { world, until } = await import(helpers);
  const w = await world({ brain: false, orca: false });
  let helper;
  try {
    const home = path.join(w.env.CREW_CONFIG_DIR, '..', 'pc');
    const cwd = path.join(home, 'work', 'till');
    const dir = path.join(home, '.claude', 'projects', '-work');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'pc-1.jsonl'), [
      { type: 'ai-title', aiTitle: 'Fix the till' },
      { type: 'user', uuid: 'u1', cwd, message: { content: 'fix it' } },
      { type: 'assistant', uuid: 'a1', cwd, message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fixed.' }] } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const sent = [];
    const sender = { running: () => false, canRun: () => true, stop: () => ({ ok: true }), send: async (s, text) => (sent.push([s.sessionId, text]), { ok: true }) };
    const { port, token, config } = { port: w.app.port, token: w.app.config.machineToken, config: w.app.config };
    helper = createHelper({ home, sender, listProcesses: async () => '', timing: { wait: 1 }, config: { urls: [`https://127.0.0.1:${port}`], token, fp: config.fp, name: 'Desk PC' } });
    helper.start();

    const job = await until(async () => (await w.call('GET', '/v1/state')).body.agents.find((a) => a.title === 'Fix the till'));
    assert.deepEqual([job.machine, job.project, job.state, job.canSend], ['Desk PC', 'till', 'done', true]);
    const chat = (await w.call('GET', `/v1/chat?agent=${job.id}`)).body;
    assert.deepEqual(chat.messages.map((m) => [m.role, m.text]), [['you', 'fix it'], ['agent', 'Fixed.']]);
    const r = await w.call('POST', '/v1/send', { body: { agent: job.id, text: '&calc "%PATH%"', requestId: 'req-e2e-0001' } });
    assert.equal(r.status, 200);
    assert.deepEqual(sent, [['pc-1', '&calc "%PATH%"']]);
  } finally {
    helper?.stop();
    await w.close();
  }
});
