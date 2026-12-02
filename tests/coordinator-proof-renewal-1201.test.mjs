// A private-network circle answers only while Gozar's proof of its address is fresh (15 s). The coordinator learns of a
// fresh proof only through hosting.watch, so watch must hand it every renewed proof, not just changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHosting} from '../lib/coordinator-hosting.mjs';

const handle={id:'route-1',generation:1};
const baseView=validUntil=>({handle,origin:'https://x.example',published:'https://x.example',state:'usable',ownership:'owner',properties:{},
  ingress:{},verification:{status:'verified',validUntil:{known:true,value:validUntil},checks:[],results:[]},limits:{recommendedPollIntervalMs:20},
  cleanup:{state:'none'},routeState:'usable',hostConfiguration:null,facts:[],actions:[]});

test('hosting.watch yields each renewed proof so a coordinator keeps serving past the first validUntil',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'proof-renewal-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let n=0;
  const routeStatus=async()=>baseView(new Date(1_800_000_000_000+(++n)*15_000).toISOString());
  const api={
    // Gozar's watchRoutes yields a snapshot, then only changes; a renewed proof is not a change (route-watch.mjs fingerprint
    // drops validUntil), so a steady route produces one event however often it is polled.
    watchRoutes:request=>(async function*(){
      yield {type:'snapshot',route:await routeStatus()};
      await new Promise(resolve=>request.signal.addEventListener('abort',resolve,{once:true}));
    })(),
    routeStatus,
  };
  const hosting=createHosting({directory,owner:'proof-renewal',api});
  const controller=new AbortController();
  const seen=[];
  const run=(async()=>{for await(const view of hosting.watch(baseView('2027-01-01T00:00:00.000Z'),controller.signal,{refreshMs:30}))seen.push(view.verification.validUntil.value);})();
  await new Promise(r=>setTimeout(r,400));
  controller.abort();await run;
  assert.ok(new Set(seen).size>=3,'expected renewed proofs to reach the coordinator, saw '+seen.length+' distinct '+new Set(seen).size);
});

test('hosting.watch does not let a polled read revive a route a change event already released',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'proof-renewal-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let polls=0;
  const released={...baseView('2027-01-01T00:00:00.000Z'),state:'released',published:null};
  const api={
    watchRoutes:request=>(async function*(){
      yield {type:'snapshot',route:baseView('2027-01-01T00:00:00.000Z')};
      yield {type:'change',route:released};
      await new Promise(resolve=>request.signal.addEventListener('abort',resolve,{once:true}));
    })(),
    // A lagging read still reports the route as usable.
    routeStatus:async()=>{polls++;return baseView('2027-01-01T00:00:15.000Z');},
  };
  const hosting=createHosting({directory,owner:'proof-latch',api});
  const controller=new AbortController();
  const states=[];
  const run=(async()=>{for await(const view of hosting.watch(baseView('2027-01-01T00:00:00.000Z'),controller.signal,{refreshMs:20}))states.push(view.state);})();
  await new Promise(r=>setTimeout(r,300));
  controller.abort();await run;
  assert.equal(states.at(-1),'released','a polled usable view must not follow the release');
});
