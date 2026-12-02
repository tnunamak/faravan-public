import {enableFixtureModel} from '../helpers/account-model-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCodexProvider} from '../../lib/v1/providers/codex.mjs';
import {parseExecutionResult} from '../../lib/harnesses/codex.adapter.mjs';
import {bindObservedAccountSelection} from '../../lib/v1/lender.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {createAccountStore,ok} from '../../lib/v1/accounts.mjs';
import {createAccountBroker} from '../../lib/v1/account-broker.mjs';
import {createAccountTransport} from '../../lib/v1/account-transport.mjs';
import {createFakeRegistry} from '../../lib/v1/providers/fixtures.mjs';
const adapter=createCodexProvider();
const response={id:'resp_fixture',object:'response',status:'completed',model:'reported-model'};

async function diagnosticTransportReply({body='data: {}\n\n',onObservation,observeStream}) {
  const transport=createAccountTransport({fetch:async()=>new Response(body,{headers:{'content-type':'text/event-stream'}})});
  const result=await transport.dispatch({
    request:{method:'POST',url:'https://provider.invalid/backend-api/codex/responses',headers:{},
      body:{kind:'replayable',open:()=>new Blob([JSON.stringify({model:'fixture',reasoning:{effort:'medium'}})]).stream()}},
    binding:{keyId:'fixture',selection:{modelId:'fixture',effortId:'medium'}},
    authorizeSend:async send=>ok(await send()),diagnoseModel:true,onObservation,observeStream,
  });
  assert.equal(result.ok,true);
  return result.value.response;
}
async function diagnosticDeadline(promise) {
  let timer;
  try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('diagnostic delayed delivery')),2000);})]);}
  finally{clearTimeout(timer);}
}
test('diagnostic transport closes without waiting for diagnostic storage',async()=>{
  const pending=Promise.withResolvers();
  const reply=await diagnosticTransportReply({onObservation:()=>pending.promise});
  try{assert.equal(await diagnosticDeadline(reply.text()),'data: {}\n\n');}
  finally{pending.resolve();}
});
test('diagnostic transport ignores diagnostic storage rejection',async()=>{
  const reply=await diagnosticTransportReply({onObservation:()=>Promise.reject(Error('diagnostic storage failed'))});
  assert.equal(await diagnosticDeadline(reply.text()),'data: {}\n\n');
});
test('diagnostic transport cancels without waiting for diagnostic storage',async()=>{
  const pending=Promise.withResolvers();
  const body=new ReadableStream({start(c){c.enqueue(Buffer.from('first'));}});
  const reply=await diagnosticTransportReply({body,onObservation:()=>pending.promise});
  const reader=reply.body.getReader();await reader.read();
  try{await diagnosticDeadline(reader.cancel());}
  finally{pending.resolve();}
});
test('diagnostic transport preserves the upstream error while storage is held',async()=>{
  const pending=Promise.withResolvers();
  const body=new ReadableStream({start(c){c.error(Error('original upstream failure'));}});
  const reply=await diagnosticTransportReply({body,onObservation:()=>pending.promise});
  try{await assert.rejects(diagnosticDeadline(reply.text()),/original upstream failure/);}
  finally{pending.resolve();}
});
test('diagnostic transport still rejects unavailable model-proof storage',async()=>{
  const reply=await diagnosticTransportReply({
    observeStream:()=>()=>({model:'fixture'}),onObservation:()=>Promise.reject(Error('model proof unavailable')),
  });
  await assert.rejects(diagnosticDeadline(reply.text()),/model proof unavailable/);
});
test('diagnostic transport captures the final processed diagnostic snapshot',async()=>{
  const captured=Promise.withResolvers();let chunk=0,reads=0;
  const body=new ReadableStream({pull(c){if(reads++<2)c.enqueue(Buffer.from('part'));else c.close();}});
  const reply=await diagnosticTransportReply({body,
    observeStream:({diagnostic})=>()=>{diagnostic.outcome='missing_model';diagnostic.created=++chunk===2;return null;},
    onObservation:(_observation,{diagnostic})=>captured.resolve(diagnostic),
  });
  assert.equal(await diagnosticDeadline(reply.text()),'partpart');
  assert.equal((await diagnosticDeadline(captured.promise)).created,true);
});
test('diagnostic transport never lets an earlier diagnostic consume model proof',async()=>{
  const models=[];let chunk=0,reads=0;
  const body=new ReadableStream({pull(c){if(reads++<2)c.enqueue(Buffer.from('part'));else c.close();}});
  const reply=await diagnosticTransportReply({body,
    observeStream:({diagnostic})=>()=>{if(++chunk===1){diagnostic.outcome='missing_model';return null;}delete diagnostic.outcome;return {model:'fixture'};},
    onObservation:observation=>{if(observation)models.push(observation.model);},
  });
  assert.equal(await diagnosticDeadline(reply.text()),'partpart');
  assert.deepEqual(models,['fixture']);
});
test('Codex execution observes completed authenticated Responses metadata, never requested stdout fields',()=>{
  assert.equal(parseExecutionResult('{"type":"turn.completed","model":"requested-model","usage":{"input_tokens":1,"output_tokens":2}}').model,null);
  assert.deepEqual(adapter.parseExecutionResponse({body:JSON.stringify(response),contentType:'application/json'}),{model:'reported-model'});
  for(const value of [{model:'requested-model'},{...response,status:'in_progress'},{...response,model:null},null])
    assert.equal(adapter.parseExecutionResponse({body:JSON.stringify(value),contentType:'application/json'}),null);
});
test('Codex stream requires completed response and refuses conflicting terminal observations',()=>{
  const event=value=>'data: '+JSON.stringify({type:'response.completed',response:value})+'\n\n';
  assert.deepEqual(adapter.parseExecutionResponse({body:event(response),contentType:'text/event-stream'}),{model:'reported-model'});
  assert.equal(adapter.parseExecutionResponse({body:'data: {"type":"response.created","response":'+JSON.stringify(response)+'}\n\n',contentType:'text/event-stream'}),null);
  assert.equal(adapter.parseExecutionResponse({body:event(response)+event({...response,model:'other'}),contentType:'text/event-stream'}),null);
});

test('Codex terminal observation requires a full frame and one completed response',()=>{
  const open=()=>adapter.observeExecutionStream({contentType:'text/event-stream'});
  const event=(type,value)=>'data: '+JSON.stringify({type,response:value})+'\r\n\r\n';
  const terminal=event('response.completed',response);
  const observe=open();
  assert.equal(observe(Buffer.from(event('response.created',response)+terminal.slice(0,-1))),null);
  assert.deepEqual(observe(Buffer.from(terminal.slice(-1))),{model:'reported-model'});
  assert.equal(open()(Buffer.from(terminal+event('response.completed',{...response,model:'other'}))),null);
  assert.equal(open()(Buffer.from(event('response.failed',response)+terminal)),null);
  assert.equal(open()(Buffer.from(event('response.completed',{...response,model:undefined}))),null);
});

test('native Codex requires agreeing response models and a matching completed response',()=>{
  const native=createCodexProvider({nativeResponses:true});
  const open=(openaiModel=null,contentType='text/event-stream')=>native.observeExecutionStream({contentType,openaiModel});
  const sse=event=>Buffer.from('data: '+JSON.stringify(event)+'\n\n');
  const created=(model,id='r')=>({type:'response.created',response:{id,headers:{'OpenAI-Model':model}}});
  const metadata=(model,id='r')=>({type:'response.metadata',response_id:id,headers:{'X-OpenAI-Model':model}});
  const completed=(extra={})=>({type:'response.completed',response:{id:'r',...extra}});
  const observe=open('provider-model','');
  assert.equal(observe(sse(created('provider-model'))),null,'headers alone do not prove completion');
  assert.equal(observe(sse(metadata(['provider-model','provider-model']))),null);
  const receipt=observe(sse(completed({model:'provider-model'})));
  assert.deepEqual(receipt,{model:'provider-model'},'the provider headers and response payload agree');
  assert.throws(()=>bindObservedAccountSelection(receipt,{modelId:'requested-model'}),{code:'model_unverified'});
  assert.deepEqual(open()(sse({type:'response.completed',response:{id:'r',headers:{'openai-model':'provider-model'}}})),
    {model:'provider-model'});
  for(const [http,events] of [
    ['provider-model',[completed({model:'different-model'})]],
    ['provider-model',[created('different-model'),completed()]],
    ['provider-model',[metadata('provider-model','another-response'),completed()]],
    [null,[created('provider-model','another-response'),completed()]],
    ['provider-model, different-model',[completed()]],
    ['', [created('provider-model'),completed()]],
    ['provider-model',[completed({status:'failed'})]],
    ['provider-model',[completed({object:'other'})]],
    ['provider-model',[{type:'response.failed',response:{id:'r'}}]],
    ['provider-model',[completed(),completed()]],
    [null,[metadata(['provider-model','different-model']),completed()]],
  ])assert.equal(open(http)(Buffer.concat(events.map(sse))),null);
  assert.deepEqual(native.parseExecutionResponse({body:JSON.stringify(response),contentType:'application/json'}),{model:'reported-model'},
    'standard JSON replies retain their strict completed-response contract');
});

test('native Codex binds a model in typed response payloads to the completed response',()=>{
  const native=createCodexProvider({nativeResponses:true});
  const observe=()=>native.observeExecutionStream({contentType:''});
  const sse=(type,response)=>Buffer.from('data: '+JSON.stringify({type,response})+'\n\n');
  const reported={id:'response-id',model:'different-from-request'};
  const completed=sse('response.completed',{id:reported.id});
  for(const type of ['response.created','response.in_progress','response.completed']){
    const stream=observe(),event=sse(type,reported);
    if(type!=='response.completed')assert.equal(stream(event),null);
    const result=stream(type==='response.completed'?event:completed);
    assert.deepEqual(result,{model:reported.model});
    assert.throws(()=>bindObservedAccountSelection(result,{modelId:'requested-model'}),{code:'model_unverified'});
  }
  assert.deepEqual(observe()(sse('response.completed',{...reported,object:'response',status:'completed'})),{model:reported.model});
  for(const [type,value] of [
    ['response.created',{...reported,id:undefined}],
    ['response.created',{...reported,id:'foreign-response'}],
    ['response.in_progress',{...reported,id:'foreign-response'}],
    ['response.created',{...reported,object:'other'}],
    ['response.output_item.done',reported],
    ['response.created',{...reported,model:'not a model'}],
    ['response.created',{...reported,model:['not-a-model']}],
  ])assert.equal(observe()(Buffer.concat([sse(type,value),completed])),null);
  assert.equal(observe()(Buffer.concat([sse('response.created',reported),
    sse('response.completed',{...reported,model:'different-at-completion'})])),null);
});

for(const barrier of ['before mutation','after mutation','caller abort after mutation'])test('cancellation '+barrier+' of response publication retains debt without accepted observation',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'faravan-observation-publication-'));
  const store=createAccountStore({directory});
  const controller=new AbortController();
  let reached,release,armed=false;
  const arrived=new Promise(resolve=>{reached=resolve;});
  const held=new Promise(resolve=>{release=resolve;});
  const transaction=store.transaction.bind(store);
  store.transaction=fn=>transaction(async state=>{
    const stop=armed;armed=false;
    if(stop&&barrier==='before mutation'){reached();await held;}
    const result=await fn(state);
    if(stop&&barrier.includes('after mutation')){reached();await held;}
    return result;
  });
  const broker=createAccountBroker({store,providers:createFakeRegistry(),clock:()=>1000,
    authority:{verify:async()=>ok({expiresAtMs:600000,fence:3})},
    proxy:{dispatch:async()=>{armed=true;return ok({streamId:'upstream',observation:{model:'fixture-model'},response:new Response('done')});},
      revokeStreams:async()=>({aborted:[],unconfirmed:['upstream']})}});
  t.after(async()=>{release();try{await broker.close();}finally{await rm(directory,{recursive:true,force:true});}});
  const flow=await broker.enroll({providerId:'codex',label:'Fixture'});
  const account=(await broker.complete({flowId:flow.value.flowId,answer:'subject'})).value;
  await enableFixtureModel(store,account.id,'fixture-model');
  const selection={providerId:'codex',accountId:account.id,modelId:'fixture-model',effortId:null};
  const issued=await broker.issueJobKey({selection,jobId:'job',attemptId:'attempt',leaseProof:{schemaVersion:1,signedEnvelope:'proof'}});
  assert.equal(issued.ok,true);
  const dispatch=broker.proxy.dispatch({key:issued.value.key,signal:controller.signal,request:{method:'POST',url:'https://synthetic.invalid/v1/messages',headers:{},body:{kind:'empty'}}});
  await arrived;
  const revoked=barrier.startsWith('caller abort')?(controller.abort(),Promise.resolve()):broker.revokeJobKey(issued.value.keyId);
  release();
  const result=await dispatch;await revoked;
  assert.equal(result.error.code,'job_key_revoked');
  assert.equal(broker.executionObservation({selection,jobId:'job',attemptId:'attempt'}),null);
  const operations=Object.values(store.get(account.id).dispatchOperations);
  assert.equal(operations.length,1,'rejected observation never erases unresolved cessation debt');
  assert.equal(operations[0].upstreamId,'upstream');
  assert.equal(operations[0].binding.attemptId,'attempt');
});

test('accepted response observation is usable before cleanup and unavailable after key revocation',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'faravan-observation-accepted-'));
  const store=createAccountStore({directory});
  const broker=createAccountBroker({store,providers:createFakeRegistry(),clock:()=>1000,
    authority:{verify:async()=>ok({expiresAtMs:600000,fence:3})},
    proxy:{dispatch:async()=>ok({streamId:'upstream',observation:{model:'fixture-model'},response:new Response('done')}),
      revokeStreams:async()=>({aborted:[],unconfirmed:['upstream']})}});
  t.after(async()=>{try{await broker.close();}finally{await rm(directory,{recursive:true,force:true});}});
  const flow=await broker.enroll({providerId:'codex',label:'Fixture'});
  const account=(await broker.complete({flowId:flow.value.flowId,answer:'subject'})).value;
  await enableFixtureModel(store,account.id,'fixture-model');
  const selection={providerId:'codex',accountId:account.id,modelId:'fixture-model',effortId:null};
  const issued=await broker.issueJobKey({selection,jobId:'job',attemptId:'attempt',leaseProof:{schemaVersion:1,signedEnvelope:'proof'}});
  const result=await broker.proxy.dispatch({key:issued.value.key,request:{method:'POST',url:'https://synthetic.invalid/v1/messages',headers:{},body:{kind:'empty'}}});
  assert.equal(result.ok,true);await result.value.response.text();
  assert.equal(broker.executionObservation({selection,jobId:'job',attemptId:'attempt'}).model,'fixture-model');
  await broker.revokeJobKey(issued.value.keyId);
  assert.equal(broker.executionObservation({selection,jobId:'job',attemptId:'attempt'}),null);
  assert.equal(Object.keys(store.get(account.id).dispatchOperations).length,1);
});

for(const interruption of ['caller abort','key revocation','deadline'])test('held publication verification settles on '+interruption+' and cannot accept late evidence',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'faravan-observation-verification-'));
  const store=createAccountStore({directory}),caller=new AbortController();
  let release,reached,postResponse=false,verificationSignal,disposed=0,dispatch;
  const held=new Promise(resolve=>{release=resolve;});
  const arrived=new Promise(resolve=>{reached=resolve;});
  const broker=createAccountBroker({store,providers:createFakeRegistry(),clock:()=>1000,
    authority:{verify:async input=>{
      if(postResponse){verificationSignal=input.signal;reached();await held;}
      return ok({expiresAtMs:600000,fence:3});
    }},proxy:{dispatch:async()=>{postResponse=true;return ok({streamId:'known-upstream',
      observation:{model:'fixture-model'},response:new Response('done')});},
      revokeStreams:async()=>({aborted:[],unconfirmed:['known-upstream']})}});
  t.after(async()=>{release();try{await dispatch;await broker.close();}finally{t.mock.timers.reset();await rm(directory,{recursive:true,force:true});}});
  const flow=await broker.enroll({providerId:'codex',label:'Fixture'});
  const account=(await broker.complete({flowId:flow.value.flowId,answer:'subject'})).value;
  await enableFixtureModel(store,account.id,'fixture-model');
  const selection={providerId:'codex',accountId:account.id,modelId:'fixture-model',effortId:null};
  const issued=await broker.issueJobKey({selection,jobId:'job',attemptId:'attempt',leaseProof:{schemaVersion:1,signedEnvelope:'proof'}});
  // Only the publication check is held; authentication and upstream completion succeed.
  if(interruption==='deadline')t.mock.timers.enable({apis:['setTimeout']});
  dispatch=broker.proxy.dispatch({key:issued.value.key,signal:caller.signal,request:{method:'POST',
    url:'https://synthetic.invalid/v1/messages',headers:{},body:{kind:'one_shot',dispose:async()=>{disposed++;}}}});
  await arrived;
  const debt=Object.values(store.get(account.id).dispatchOperations);
  assert.equal(debt.length,1);
  assert.equal(debt[0].upstreamId,'known-upstream','known debt is saved before waiting on publication authority');
  assert.equal(debt[0].binding.attemptId,'attempt');
  let revoke;
  if(interruption==='caller abort')caller.abort('fixture cancellation');
  else if(interruption==='key revocation')revoke=broker.revokeJobKey(issued.value.keyId);
  else t.mock.timers.tick(10000);
  const result=await Promise.race([dispatch,delay(2000).then(()=>null)]);
  assert.notEqual(result,null,'dispatch must finish without releasing the uncooperative verifier');
  assert.equal(result.ok,false);
  assert.equal(result.error.code,interruption==='deadline'?'authority_unavailable':'job_key_revoked');
  assert.equal(verificationSignal.aborted,true,'the underlying coordinator read also receives cancellation');
  assert.equal(disposed,1);
  assert.equal(broker.executionObservation({selection,jobId:'job',attemptId:'attempt'}),null);
  release();await revoke;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(disposed,1,'late verification cannot dispose or publish twice');
  assert.equal(broker.executionObservation({selection,jobId:'job',attemptId:'attempt'}),null);
  assert.equal(Object.values(store.get(account.id).dispatchOperations)[0].upstreamId,'known-upstream');
});
