import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { world } from './helpers.mjs';
import { createFollower } from '../transcripts.mjs';
import { createPictures } from '../pictures.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL+WQAAAABJRU5ErkJggg==';
test('Crew upload and Claude owner and result pictures reach chat, never arbitrary text paths', async t => {
  const w = await world({ brain: false, orca: false });
  t.after(() => w.close());
  const file = path.join(w.home, '.claude', 'projects', '-work-app', 's1.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  w.deck.data.sessions[0].file = file;
  const project = path.join(w.home, 'project');
  fs.mkdirSync(project);
  w.deck.data.sessions[0].cwd = project;
  const upload = data => w.call('POST', '/v1/picture-notes', { body: { attachments: [{ name: 'note.png', data }] } });
  assert.equal((await upload('YWJj')).status, 400);
  const { body: { paths } } = await upload(png);
  const row = (uuid, content, type='user') => ({ type, uuid, message: { content }, timestamp: new Date().toISOString() });
  const image = { type:'image', source:{ data: png } };
  const attach = p => 'Please fix\n\nAttached files (open them):\n' + p;
  const outside = path.join(w.dir, 'outside.png');
  fs.writeFileSync(outside, Buffer.from(png, 'base64'));
  const shot = path.join(project, 'screen.png');
  fs.writeFileSync(shot,Buffer.from(png,'base64'));
  fs.writeFileSync(file, [row('a',[image]), row('b',[image],'assistant'), row('c',attach(paths[0])), row('d',attach(outside)),
    row('e',[{ type:'text', text:`![Screen](${shot})` }],'assistant')].map(r=>JSON.stringify(r)).join('\n')+'\n');
  const agent = await w.agent('Fix the login page');
  const { messages } = (await w.call('GET','/v1/chat?agent='+agent.id)).body;
  assert.deepEqual(messages.map(m=>m.images?.[0].w),[1,1,1,undefined,1]);
  assert.equal(JSON.stringify(messages).includes(png),false);
});

test('large Codex boundary record retains only offsets, full and small can be read again', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-picture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'test.jsonl');
  const data = Buffer.concat([Buffer.from(png,'base64'),Buffer.alloc(2100000)]);
  fs.writeFileSync(file, JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[
    {type:'input_image',image_url:'data:image/png;base64,'+data.toString('base64')}]}})+'\n');
  const { rows } = createFollower()(file).state;
  assert.ok(JSON.stringify(rows).length < 512);
  const pics = createPictures({dir});
  const [{id}] = pics.attach(rows,{file}).get(rows[0].id);
  assert.ok(pics.picture(id).data.equals(data));
  assert.equal((await pics.small(data)).type,'image/png');
});

test('Alfred receives the marked image once and the owner sees it in the chat', async t => {
  const got = [];
  const chief = { createChief: () => ({
    agent: () => ({ id: 'chief', title: 'Chief', tool: 'Chief', project: 'Chief', state: 'idle', at: 1, canSend: true, canStop: false, pinned: true, doing: '' }),
    media: async m => { got.push(m); return {ok:true}; },
    chat: async () => ({agent:'chief',rev:'1',messages:[]}),
    onState: async () => {}, tick: async () => {}, close() {},
  }) };
  const w = await world({ orca:false, brain:false, extra:{ modules:{ projects:null, chief } } });
  t.after(()=>w.close());
  await w.agent('Chief');
  const body = {requestId:'picture-note-001',text:'1 (top left): A little smaller',picture:{name:'Notes.png',data:png}};
  for (let i=0;i<2;i++) {
    const answer = await w.call('POST','/v1/chief/media',{body,headers:{'Content-Type':'application/json'}});
    assert.equal(answer.status,200);
  }
  assert.equal(got.length,1);
  assert.equal(got[0].text,body.text);
  assert.equal(fs.readFileSync(got[0].file,'base64'),png);
  const {messages} = (await w.call('GET','/v1/chat?agent=chief')).body;
  assert.equal(messages[0].role,'you');
  assert.equal(messages[0].images[0].h,1);
  assert.equal(messages[0].attached,undefined);
});
