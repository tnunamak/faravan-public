import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {appFixture,api,syntheticBackend} from './helpers/v1-app-fixture.mjs';
import {createFakeRegistry} from '../lib/v1/providers/fixtures.mjs';
import {createAccountStore} from '../lib/v1/accounts.mjs';
import {createAccountsApi} from '../lib/v1/accounts-http.mjs';
import {agentRowVM,lendingAccountAgentVM} from '../ui/v1/src/view-models.mjs';

for(const scenario of ['disabled','no_models','ready']) test('Lend matches account offers: '+scenario,{timeout:60000},async t=>{
  const f=await appFixture(t),home=await f.home('owner');
  const backend=syntheticBackend(f.root);
  backend.prepareAccountRun=async()=>assert.fail('a status read never starts a job');
  const providers=createFakeRegistry();
  const {app}=await f.start('owner',{backend,accountProviders:providers,syntheticAccounts:false});
  const started=await api(app,'/api/accounts',{method:'POST',body:{providerId:'codex',label:'Personal',operationId:'enroll'}});
  const connected=await api(app,'/api/accounts/flows/'+started.value.flowId+'/complete',{method:'POST',body:{}});
  const id=connected.value.id;
  // The fixture model has no shipped default; choose it explicitly, as a person can in Accounts.
  let revision=(await api(app,'/api/accounts')).revision;
  await api(app,'/api/accounts/'+id+'/settings',{method:'POST',body:{expectedRevision:revision,
    enabled:scenario!=='disabled',modelPreference:{modelId:'fixture-model',enabled:scenario!=='no_models',effortIds:null}}});
  const store=createAccountStore({directory:join(home,'v1','accounts')});
  const offers=createAccountsApi({store,providers,broker:{list:async()=>[]}}).advertise();
  const agent=(await api(app,'/api/agents')).find(agent=>agent.id==='codex');
  const projected=lendingAccountAgentVM(agent),row=agentRowVM(projected);
  assert.equal(agent.lendingAccount.signedIn,true,'authentication truth stays separate from lending eligibility');
  assert.equal(offers.length,scenario==='ready'?1:0);
  assert.equal(projected.canChoose,offers.length>0,'selection agrees with actual advertised account models');
  assert.equal(row.state==='ready',offers.length>0,'Ready agrees with actual advertised account models');
  if(scenario!=='ready'){
    assert.equal(row.canEnable,false);
    assert.equal(row.canSignIn,false,'a disabled account does not ask for another sign-in');
    assert.match(row.word,scenario==='disabled'?/disabled/i:/model/i);
  }
  const after=(await api(app,'/api/accounts')).accounts.find(account=>account.id===id);
  assert.equal(after.enabled,scenario!=='disabled','projection does not change the owner setting');
});
