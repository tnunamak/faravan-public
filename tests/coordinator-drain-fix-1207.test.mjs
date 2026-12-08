import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openV1Store } from '../lib/v1/store.mjs';
import { createDrainController, DRAIN_PATH } from '../lib/v1/loopback-security.mjs';

const origin='https://fixture.invalid';
const circle='00000000-0000-4000-8000-000000000001';
const now=1800000000;

test('drain counts durable stopping compute even after the job becomes terminal and the store reopens', t=>{
  const dir=mkdtempSync(join(tmpdir(),'faravan-drain-proof-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'store.sqlite');
  // Local inert preexisting-state fixture. No request proof, routes or listeners.
  const seed=new DatabaseSync(path);
  seed.exec('CREATE TABLE circle(id TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE rosters(id TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE jobs(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,data TEXT NOT NULL); CREATE TABLE attempts(id TEXT PRIMARY KEY,data TEXT NOT NULL)');
  const put=(db,table,id,value)=>db.prepare('INSERT OR REPLACE INTO '+table+'(id,data) VALUES(?,?)').run(id,JSON.stringify(value));
  const attempt={attempt_id:'fixture-attempt',job_digest:'fixture-job',generation:1,
    state:'cancelled',execution_started_at:'2027-01-15T08:00:00Z',execution_observed_at:'2027-01-15T08:00:01Z',
    compute_stopped:false};
  try {
    put(seed,'circle','config',{circle,origin,lanMode:false,epoch:1,limits:{}});
    put(seed,'rosters','1',{signed:{payload:{members:[]}}});
    put(seed,'jobs','fixture-job',{job_digest:'fixture-job',state:'cancelled',current_attempt:attempt.attempt_id,terminal_at:now});
    put(seed,'attempts',attempt.attempt_id,attempt);
  } finally {seed.close();}
  const count=()=>{
    const store=openV1Store({path,circle,origin,clock:()=>now});
    try { return store.runningJobCount(); }
    finally {store.close();}
  };
  assert.equal(count(),1,'terminal display state is not compute-stop proof');
  const record=new DatabaseSync(path);
  try {
    record.prepare("UPDATE attempts SET data=json_set(data,'$.compute_stopped',json('true')) WHERE id=?").run(attempt.attempt_id);
  } finally {record.close();}
  assert.equal(count(),0,'the persisted stop observation—not the terminal flag—releases the drain');
});

const fixtureSecret='local-drain-unit-fixture';
const fakeRequest=()=>({method:'POST',url:DRAIN_PATH,socket:{remoteAddress:'127.0.0.1'},
  headers:{host:'127.0.0.1','x-faravan-drain-secret':fixtureSecret}});
const response=()=>({writeHead(status){this.status=status;},end(body){this.body=JSON.parse(body.toString());}});

test('a throwing count holds the drain across polls until it can prove zero',async t=>{
  t.mock.timers.enable({apis:['setInterval','setImmediate']});
  let state='throw';
  const reasons=[];
  const controller=createDrainController({secret:fixtureSecret,pollMs:5,
    runningJobs:()=>{if(state==='throw')throw Error('private fixture diagnostic');return state==='unknown'?{running:0,unknown:1}:0;},
    shutdown:reason=>reasons.push(reason)});
  const out=response();
  assert.equal(await controller.handle(fakeRequest(),out),true);
  assert.equal(out.status,200);
  assert.equal(out.body.running_jobs,null);
  assert.equal(out.body.reason,'running_job_count_unavailable');
  assert.doesNotMatch(JSON.stringify(out.body),/private fixture/);
  assert.equal(controller.gate.draining,true);
  t.mock.timers.tick(5);
  state='unknown';
  t.mock.timers.tick(5);
  assert.deepEqual(reasons,[]);
  state='clear';
  t.mock.timers.tick(5);
  assert.deepEqual(reasons,['drain']);
});

test('a zero read cannot close the drain if the next observation is unknown',async t=>{
  t.mock.timers.enable({apis:['setInterval','setImmediate']});
  let state=0;
  const reasons=[];
  const controller=createDrainController({secret:fixtureSecret,pollMs:5,
    runningJobs:()=>{if(state===null)throw Error('fixture count unavailable');return state;},
    shutdown:reason=>reasons.push(reason)});
  const out=response();
  await controller.handle(fakeRequest(),out);
  assert.equal(out.body.running_jobs,0);
  state=null;
  t.mock.timers.tick(5);
  assert.deepEqual(reasons,[]);
  state=0;
  t.mock.timers.tick(5);
  assert.deepEqual(reasons,['drain']);
});
