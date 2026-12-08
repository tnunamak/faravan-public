import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import * as p from '../lib/protocol/index.mjs';
import {currentReceipt} from './helpers/current-job-advertisement.mjs';
import {fp,iso,storeFixture} from './protocol-replay/store-fixture.mjs';

const golden=JSON.parse(readFileSync(new URL('../docs/protocol/vectors/golden.json',import.meta.url)));
assert.match(golden.warning,/TEST-ONLY/);
const template=kind=>golden.objects[kind].envelope.payload;
const day=86400;
const jobRoute=digest=>'/jobs/'+digest.slice(7);
const withDB=(f,fn)=>{
  const db=new DatabaseSync(f.databasePath);
  try{return fn(db);}finally{db.close();}
};
const obligations=f=>withDB(f,db=>db.prepare('SELECT data FROM unresolved_attempts').all().map(row=>JSON.parse(row.data)));
const deleteJob=(f,digest)=>f.store.deleteJob(fp[0],digest,f.ctx(0,'POST',jobRoute(digest)+'/delete',{}));
const cancel=(f,digest)=>{
  const signed=f.sign('cancellation',{...template('cancellation'),job_digest:digest,author:fp[0],
    roster_epoch:f.epoch,created_at:iso(f.now),reason:'synthetic retirement cancellation'},0);
  return f.store.cancel(signed,f.ctx(0,'POST',jobRoute(digest)+'/cancel',signed));
};
const stopped=(f,a,device,key)=>{
  const body={generation:a.generation,stopped_at:iso(f.now)};
  return f.store.stopped(fp[device],a.attempt_id,a.generation,body.stopped_at,
    f.ctx(device,'POST','/attempts/'+a.attempt_id+'/stopped',body,key?{idempotency_key:key}:{}));
};

for(const mode of ['manual','30-day collection'])test(mode+': retirement preserves unresolved stop through reopen',t=>{
  const f=storeFixture(t), {digest,job}=f.publish(), a=f.claim(digest,1);
  f.start(a,1);f.observe(a,1);assert.equal(cancel(f,digest).compute_stopped,false);
  assert.equal(f.store.runningJobCount(),1);
  // Keep the signing roster and clock fresh; age just the synthetic terminal row.
  if(mode==='30-day collection'){
    withDB(f,db=>db.prepare("UPDATE jobs SET data=json_set(data,'$.terminal_at',?) WHERE id=?").run(f.now-30*day,digest));
    assert.throws(()=>f.get(digest),{code:'not_found'}); // auth succeeds; maintenance commits before the read refusal.
  }else {
    assert.equal(deleteJob(f,digest).deleted,true);
  }
  assert.equal(f.store.runningJobCount(),1,'retiring must not manufacture stopped compute');
  f.reopen();
  assert.equal(f.store.runningJobCount(),1);
  assert.deepEqual(obligations(f),[{attempt_id:a.attempt_id,job_digest:digest,device:fp[1],
    state:'unresolved',unresolved_at:iso(f.now)}]);
  withDB(f,db=>{
    assert.equal(db.prepare('SELECT count(*) AS n FROM attempts').get().n,0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM jobs').get().n,0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM artifacts').get().n,0);
    if(mode==='manual')db.exec("UPDATE circle SET data=json_set(data,'$.limits.circleJobs',1,'$.limits.deviceJobs',1) WHERE id='config'");
  });

  // A fresh job still fits after retirement, with one live/retained slot and
  // the old tombstone already present. Keep the new job unclaimed.
  if(mode==='manual') {
    f.reopen();
    f.upload(job.payload.source.artifact);f.upload(job.payload.prompt);
    const next=f.sign('job',{...job.payload,intent_id:randomUUID()},0);
    assert.equal(f.store.publishJob(next,f.ctx(0,'POST','/jobs',next)).job_digest,p.digest(next.payload));
    assert.equal(f.store.runningJobCount(),1);
  }
  assert.throws(()=>stopped(f,{...a,generation:a.generation+1},1),{code:'stale_attempt'});
  assert.throws(()=>stopped(f,a,3),{code:'forbidden'});
  assert.equal(f.store.runningJobCount(),1);
  const key=randomUUID(), receipt=stopped(f,a,1,key);
  assert.deepEqual(receipt,{retired:true,attempt_id:a.attempt_id,job_digest:digest,
    generation:a.generation,holder:fp[1],compute_stopped:true,stopped_at:iso(f.now)});
  assert.deepEqual(stopped(f,a,1,key),receipt,'the same stopped key replays after the row is cleared');
  assert.throws(()=>stopped(f,a,1),{code:'not_found'},'absence is not a new successful stop report');
  f.reopen();
  assert.deepEqual(obligations(f),[]);
  assert.equal(f.store.runningJobCount(),0);
});

test('retiring an accepted result still replays its original completion answer',t=>{
  const f=storeFixture(t), {digest,job}=f.publish(), a=f.claim(digest,1,120);
  const started=iso(f.now);f.start(a,1);f.observe(a,1);f.advance(50);
  const result=template('result');
  f.upload(result.candidate,1);f.upload(result.transcript,1);
  const signed=f.sign('result',{...result,job_digest:digest,attempt_id:a.attempt_id,generation:a.generation,
    executor:fp[1],roster_epoch:f.epoch,submitted_at:iso(f.now),
    receipt:currentReceipt({...result.receipt,source:job.payload.source,started_at:started,finished_at:iso(f.now)},a.selection)},1);
  const complete=()=>f.store.complete(signed,f.ctx(1,'POST','/attempts/'+a.attempt_id+'/complete',signed));
  const ack=complete();
  assert.equal(ack.status,'result-accepted');
  deleteJob(f,digest);f.reopen();
  assert.deepEqual(complete(),ack);
  assert.deepEqual(obligations(f),[]);
  assert.equal(f.store.runningJobCount(),0);
});

test('a cancelled attempt that explicitly never started does not block retirement',t=>{
  const f=storeFixture(t), {digest}=f.publish();
  f.claim(digest,1);
  cancel(f,digest);deleteJob(f,digest);
  assert.deepEqual(obligations(f),[]);
  assert.equal(f.store.runningJobCount(),0);
});
