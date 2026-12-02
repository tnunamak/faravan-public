import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {appFixture,api,syntheticBackend,waitFor} from './helpers/v1-app-fixture.mjs';
import {createFakeRegistry} from '../lib/v1/providers/fixtures.mjs';
import {createAccountStore} from '../lib/v1/accounts.mjs';

test('Ask publishes a measured-spare account for review and Automatic withdraws it',{timeout:90000},async t=>{
  const f=await appFixture(t),backend=syntheticBackend(f.root);
  backend.prepareAccountRun=async()=>assert.fail('a heartbeat cannot start a job');
  const {lender,circle}=await f.connect({backend,accountProviders:createFakeRegistry(),syntheticAccounts:false,heartbeatMs:500});
  const {app,home}=lender;
  const flow=await api(app,'/api/accounts',{method:'POST',body:{providerId:'codex',label:'Personal',operationId:'enroll'}});
  const {value:account}=await api(app,'/api/accounts/flows/'+flow.value.flowId+'/complete',{method:'POST',body:{}});
  const {revision}=await api(app,'/api/accounts');
  await api(app,'/api/accounts/'+account.id+'/settings',{method:'POST',body:{expectedRevision:revision,
    modelPreference:{modelId:'fixture-model',enabled:true,effortIds:null}}});
  await api(app,'/api/lending/limits',{method:'POST',body:{lendingPolicy:{protectionPosition:'keep_more_for_me'}}});
  await api(app,'/api/agents/codex',{method:'POST',body:{useForLending:true}});
  const store=createAccountStore({directory:join(home,'v1','accounts')});
  await store.transaction(state=>{
    const record=state.records[account.id],now=Date.now();
    record.usage={state:'ready',lastAttemptAtMs:now,nextReadAtMs:now+3600000,jobReadings:[],windowHistory:[],reading:{
      schemaVersion:1,accountId:account.id,observationId:'measured-spare',sequence:1,observedAtMs:now,
      windows:[{id:'seven_day',instance:'weekly',capacityMicro:100000000,usedLoMicro:13000000,usedHiMicro:13000000,
        resetsAtMs:now+7*86400000,maxOwnerRateMicroPerMs:0}],coverage:{kind:'unknown'}}};
  });
  await api(app,'/api/lending/mode',{method:'POST',body:{circle:circle.id,mode:'ask'}});
  const offset=f.heartbeats?.length??0;
  await api(app,'/api/lending/on',{method:'POST',body:{circle:circle.id}});
  const beat=await waitFor(()=>f.heartbeats?.slice(offset).find(body=>body.accounts?.some(row=>row.accountId===account.id)),
    'Ask review candidate reaches the circle',15000);
  assert.equal(beat.accounts[0].accountId,account.id);
  const autoOffset=f.heartbeats.length;
  await api(app,'/api/lending/mode',{method:'POST',body:{circle:circle.id,mode:'auto'}});
  await waitFor(()=>f.heartbeats.slice(autoOffset).find(body=>!body.accounts?.some(row=>row.accountId===account.id)),
    'Automatic protection withdraws the same account',15000);
  assert.equal(backend.calls.some(([kind])=>kind==='run'),false);
});
