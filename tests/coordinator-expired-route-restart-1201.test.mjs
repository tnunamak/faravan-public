import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHosting, publishedOrigin} from '../lib/coordinator-hosting.mjs';

const target = '127.0.0.1:31234';
const origin = 'https://coordinator.example.test';
const approval = {kind:'route', candidateToken:'fixture'};
function view(operationId, generation, expires, reach) {
  return {operationId, state:expires ? 'expired' : 'usable', published:origin,
    handle:{kind:'durable', id:'durable-host', generation}, cleanup:{state:'none'},
    binding:{target:{known:true,value:target},reach:{known:true,value:reach}},
    verification:{status:'verified', subject:{target,origin,handleGeneration:generation},
      validUntil:{known:true,value:new Date(Date.now()+(expires ? -60000 : 60000)).toISOString()}}};
}

async function fixture(t, reach, {advance=true}={}) {
  const directory=await mkdtemp(join(tmpdir(),'coordinator-expired-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let route;
  const calls=[];
  const api={
    async listRoutes() { return {routes:route ? [route] : []}; },
    async ensureRoute(request) {
      calls.push(request);
      if (request.approval) return route=view(request.operationId,1,false,reach);
      if (request.operationId) return route; // Explicit IDs replay the old journal.
      return route=view(route.operationId,route.handle.generation+(advance?1:0),false,reach);
    },
    async routeStatus({handle}) {
      assert.deepEqual(handle,route.handle);
      return route;
    },
  };
  const open=()=>createHosting({directory,owner:'coordinator-expired-fixture',api});
  const exposure=open();
  const spec={target,reach,usage:'durable'};
  await exposure.select(spec,{providerId:'fixture'});
  const initial=await exposure.start(approval);
  assert.equal(publishedOrigin(initial,target),origin);
  route=view(initial.operationId,1,true,reach);
  return {initial,restarted:open(),calls};
}

test('startup re-verifies an expired, approved durable tailnet route', async t=>{
  const {initial,restarted,calls}=await fixture(t,'tailnet');
  const expired=await restarted.status();
  assert.equal(expired.state,'expired');
  assert.equal(publishedOrigin(expired,target),null);
  const resumed=await restarted.start(undefined,{explicit:false});
  assert.equal(publishedOrigin(resumed,target),origin);
  assert.equal(resumed.operationId,initial.operationId);
  assert.equal(resumed.handle.id,initial.handle.id);
  assert.equal(resumed.handle.generation,initial.handle.generation+1);
  assert.deepEqual(restarted.read().handle,resumed.handle);
  assert.equal(calls.length,2);
  for (const key of ['operationId','approval','reconsent']) assert.equal(Object.hasOwn(calls[1],key),false);
});

test('an expired internet route requires fresh consent before recovery', async t=>{
  const {restarted,calls}=await fixture(t,'internet');
  await assert.rejects(restarted.start(undefined,{explicit:false}),{code:'consent_required'});
  assert.equal(calls.length,1);
  assert.equal(restarted.read().handle.generation,1);
});

test('re-verifying an expired tailnet route that keeps its handle generation still recovers', async t=>{
  const {initial,restarted}=await fixture(t,'tailnet',{advance:false});
  const resumed=await restarted.start(undefined,{explicit:false});
  assert.equal(publishedOrigin(resumed,target),origin);
  assert.equal(resumed.handle.generation,initial.handle.generation);
});
