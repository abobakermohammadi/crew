import assert from 'node:assert/strict';
import { scenario } from '../projects/test/helpers.mjs';

const list = c => c.projects.routes({})['GET /v1/accounts']();
const body = async c => ({id:await c.projectId(),place:'mac',harness:'codex',task:'test',requestId:'test-account'});
scenario('closed Orca gives a reason and rejects a requested account', async (w,c) => {
  const r = await list(c);
  assert.deepEqual(r.accounts, []);
  assert.ok(r.why);
  await assert.rejects(c.projects.start({...await body(c),account:'a-1234567890123456'}));
});
scenario('masked, cached accounts and one-tap offer without switching', async (w,c) => {
  w.flag('orca-on');
  const {accounts} = await list(c);
  assert.deepEqual(accounts.map(a=>a.state),['out','low','ok']);
  assert.doesNotMatch(JSON.stringify(accounts),/private|abobaker|secret/);
  assert.deepEqual(await list(c),{accounts});
  assert.equal(w.calls('orca').filter(x=>x.args[0]==='account').length,1);
  const start = await body(c);
  await assert.rejects(c.projects.start(start), e=>{
    assert.equal(e.status,409);
    assert.equal(e.code,'account_out');
    assert.deepEqual(e.better,{id:accounts[2].id,label:'som…@example.com 3',left:100});
    return true;
  });
  assert.ok(!w.calls('orca').some(x=>x.args[1]==='select'));
  await assert.rejects(c.projects.start({...start,harness:'claude',account:accounts[2].id}));
});
for (const fail of ['', 'refuse-select','refuse-launch']) scenario('selected launch restores and verifies '+fail, async (w,c)=>{
  w.flag('orca-on');
  if(fail) w.flag(fail);
  const account = (await list(c)).accounts[2].id;
  const job = await c.done(c.projects.start({...await body(c),account}));
  assert.equal(job.state, fail?'failed':'done',job.error);
  const calls = w.calls('orca').map(x=>x.args);
  assert.deepEqual(calls.filter(a=>a[1]==='select').map(a=>a.find(v=>v.startsWith('--account='))),['--account=privateC','--account=privateA']);
  assert.equal(calls.filter(a=>a[1]==='launch' && a.some(v=>v.startsWith('--worktree=path:'))).length,fail==='refuse-select'?0:1);
  assert.equal(calls.filter(a=>a[0]==='account').at(-1)[1],'list');
  assert.ok(!w.calls('codex').some(x=>x.args[0]==='exec'));
}, {extra:{orcaStarts:true}});

import { test } from 'node:test';
import { createAccounts } from '../projects/accounts.mjs';
import { world } from './helpers.mjs';
import * as projects from '../projects/index.mjs';

test('selection is serialized, restores system, and a failed restoration blocks later starts', async () => {
  let active = null, stuck = false;
  const accounts = createAccounts({
    running: async () => true,
    async json(args) {
      if (args[1] === 'select') {
        const value = args[3].slice('--account='.length);
        if (!stuck || value !== 'system') active = value === 'system' ? null : value;
        return {result:{}};
      }
      return {result:{codex:{activeAccountId:active,accounts:[{id:'one'},{id:'two'}]}}};
    },
  });
  const [a,b] = (await accounts.list()).accounts;
  const seen = [];
  await Promise.all([a,b].map(row => accounts.launch(row.id,async ()=>{
    seen.push(active);
    await new Promise(resolve => setImmediate(resolve));
    seen.push(active);
  })));
  assert.deepEqual(seen,['one','one','two','two']);
  assert.equal(active,null);
  stuck = true;
  await assert.rejects(accounts.launch(a.id,async ()=>{}),/could not verify/);
  await assert.rejects(accounts.launch(undefined,async ()=>assert.fail()),/could not verify/);
});

scenario('authenticated HTTP offer survives the default rest setting and error serialization', async w => {
  w.flag('orca-on');
  const server = await world({brain:false,orca:false,extra:{
    modules:{projects,chief:null},extras:{projectsOptions:{resolveCli:w.resolveCli,env:w.env}}
  }});
  try {
    const route = '/v1/accounts';
    assert.equal((await server.call('GET',route,{token:null})).status,401);
    const list = await server.call('GET',route);
    assert.equal(list.status,200);
    const r = await server.call('POST','/v1/projects/start',{body:{
      place:'mac',harness:'codex',task:'test',requestId:'http-accounts',id:'unused'
    }});
    assert.equal(r.status,409);
    assert.equal(r.body.code,'account_out');
    assert.equal(r.body.better.id,list.body.accounts[2].id);
    assert.doesNotMatch(list.text+r.text,/private|abobaker|secret/);
  } finally { await server.close(); }
});
