import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import {appFixture,api,waitFor} from './helpers/v1-app-fixture.mjs';
import {enrollSyntheticAccount,syntheticConfiguration} from './helpers/synthetic-run-account.mjs';

const harness='claude-code-subscription';

// The owner's model for an agent is saved with the agent; a friend who leaves the model open must get that model on the account.
// The account itself lists sonnet first, so only the owner's choice can put haiku ahead.
async function lend(t,ownerModel){
  const f=await appFixture(t);
  const {owner,lender,circle,realHeartbeats}=await f.realConnect({lenderOptions:{syntheticAccounts:'claude'}});
  const account=await enrollSyntheticAccount(lender.app,api,lender.home,syntheticConfiguration('claude'));
  const {revision}=await api(lender.app,'/api/accounts');
  const ordered=await api(lender.app,'/api/accounts/'+account.id+'/settings',{method:'POST',
    body:{expectedRevision:revision,modelOrder:['claude-sonnet-5-6','claude-haiku-5-5','claude-haiku-4-5']}});
  assert.equal(ordered.ok,true,JSON.stringify(ordered));
  if(ownerModel)await api(lender.app,'/api/agents/'+harness+'/run',{method:'POST',body:{model:ownerModel,effort:null}});
  await api(lender.app,'/api/lending/limits',{method:'POST',body:{dailyJobs:5,dailyMinutes:60,maxWallSeconds:1200,idleOnly:false}});
  await api(lender.app,'/api/agents/'+harness,{method:'POST',body:{useForLending:true}});
  await api(lender.app,'/api/lending/mode',{method:'POST',body:{circle:circle.id,mode:'auto'}});
  await api(lender.app,'/api/lending/on',{method:'POST',body:{circle:circle.id}});
  await waitFor(()=>realHeartbeats.filter(row=>row.device===lender.app.device.keyId).at(-1)?.body.accounts?.some(a=>a.accountId===account.id),'the account is advertised',30000);
  const client=await owner.app.device.client(circle.id);
  return async runRequest=>{
    const sent=await api(owner.app,'/api/jobs',{headers:{'sparekin-confirm':'yes'},method:'POST',body:{circle:circle.id,prompt:'Which model',
      git:'https://github.com/example/synthetic.git',commit:'1'.repeat(40),harness,...(runRequest?{model:runRequest}:{})}});
    const view=await waitFor(async()=>{const v=await client.getJob(sent.jobDigest);return v.state==='result-accepted'?v:null;},'the result',60000);
    return (await client.fetchResult(sent.jobDigest,{includeMetadata:true,attempt:view.current_attempt})).receipt.selection;
  };
}

test('a borrower who leaves the model open gets the model the owner chose',{timeout:180000},async t=>{
  const run=await lend(t,'claude-haiku-5-5');
  assert.equal((await run(null)).modelId,'claude-haiku-5-5');
});

test('a borrower who asks for an allowed model still gets it',{timeout:180000},async t=>{
  const run=await lend(t,'claude-haiku-5-5');
  assert.equal((await run('claude-sonnet-5-6')).modelId,'claude-sonnet-5-6');
});

test('with no owner choice the first model in account order runs',{timeout:180000},async t=>{
  const run=await lend(t,null);
  assert.equal((await run(null)).modelId,'claude-sonnet-5-6');
});
