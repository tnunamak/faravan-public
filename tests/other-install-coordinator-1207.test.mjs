import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {hostname,tmpdir} from 'node:os';
import {join} from 'node:path';
import * as intent from '../lib/v1/host-intent.mjs';
import {coordinatorOwnerAlive,PREVIOUS_COORDINATOR_OTHER_INSTALL} from '../lib/v1/coordinator-owner.mjs';

const oldEntry='/synthetic/old-faravan/sparekin-coordinator';
const configPath='/synthetic/faravan-owner/config.json';

function wanted(t) {
  const home=fs.mkdtempSync(join(tmpdir(),'faravan-migrating-owner-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  fs.writeFileSync(join(home,'host.json'),JSON.stringify({
    protocol_version:1,host_wanted:true,circle_id:'fixture-circle',status_path:join(home,'status.json'),
    reachability:{kind:'lan'},stop_generation:'fixture-generation',
  }));
  return home;
}

test('resume preserves the named other-install refusal and does not start a second host',async t=>{
  const coordinatorHome=wanted(t);
  const message='The recorded hosting program is '+oldEntry;
  const result=await intent.resumeWantedHost({
    coordinatorHome,
    processExists(){throw Object.assign(new Error(message),{code:PREVIOUS_COORDINATOR_OTHER_INSTALL});},
    start(){assert.fail('the other install is still serving');},
  });
  assert.deepEqual(result,{resumed:false,reason:'other_install',code:PREVIOUS_COORDINATOR_OTHER_INSTALL,message,olderCoordinator:null});
});

test('the other-install blocker tells the person where to stop hosting',()=>{
  assert.equal(typeof intent.otherInstallResumeBlocker,'function');
  const result=intent.otherInstallResumeBlocker({reason:'other_install',code:PREVIOUS_COORDINATOR_OTHER_INSTALL});
  assert.equal(result?.code,PREVIOUS_COORDINATOR_OTHER_INSTALL);
  assert.match(result?.message,/appears to be running from a different Faravan installation/i);
  assert.match(result?.message,/stop hosting there if it is still active/i);
  assert.doesNotMatch(result?.message,/is still hosting/i,'the text must not claim more than was observed');
  assert.equal(intent.otherInstallResumeBlocker({reason:'unknown'}),null);
});

test('generic ownership failure and same-install reuse do not change',async t=>{
  const coordinatorHome=wanted(t);
  const start=()=>assert.fail('should not start a second host');
  const result=await intent.resumeWantedHost({coordinatorHome,start,processExists(){throw new Error('opaque failure');}});
  assert.deepEqual(result,{resumed:false,reason:'unknown'});
  assert.deepEqual(await intent.resumeWantedHost({coordinatorHome,start,processExists:()=>true}),{resumed:false,reason:'running'});
});

function fakeOtherInstall({start='12345',boot='fixture-boot',config=configPath,extra=[]}={}) {
  const pid=42421;
  const status={protocol_version:1,status:'listening',pid,owner:{
    version:1,platform:'linux',host:hostname(),pid,boot:'fixture-boot',namespace:'fixture-pid-namespace',
    start:'12345',config:configPath,
  }};
  const seen=[];
  const stat='S '+Array.from({length:18},()=> '0').join(' ')+' '+start;
  const io={platform:'linux',
    readFile(file){
      if(file==='/proc/sys/kernel/random/boot_id')return boot;
      if(file.endsWith('/stat'))return pid+' (fixture) '+stat;
      if(file.endsWith('/cmdline'))return ['/synthetic/node',oldEntry,'--host-config',config,...extra,''].join('\0');
      assert.fail('unexpected read '+file);
    },
    readlink(file){
      if(file.endsWith('/ns/pid'))return 'fixture-pid-namespace';
      assert.fail('unexpected readlink '+file);
    },
    realpath(file){return file;},
    probe(pid,signal){seen.push([pid,signal]);},
  };
  return {status,io,seen};
}

test('the recorded other-install error names the observed script and probes without signaling',()=>{
  const {status,io,seen}=fakeOtherInstall();
  assert.throws(()=>coordinatorOwnerAlive(status,configPath,io),error=>
    error.code===PREVIOUS_COORDINATOR_OTHER_INSTALL&&error.message.includes(oldEntry));
  assert.ok(seen.length>0);
  assert.ok(seen.every(([,signal])=>signal===0),'only synthetic liveness probes, no stop signal');
});

test('a reused PID, another boot or a different command does not become a named match or authorize a signal',()=>{
  for(const fixture of [{start:'99999'},{boot:'other-fixture-boot'}]) {
    const {status,io,seen}=fakeOtherInstall(fixture);
    assert.equal(coordinatorOwnerAlive(status,configPath,io),false);
    assert.ok(seen.every(([,signal])=>signal===0));
  }
  for(const fixture of [{config:'/synthetic/another-owner/config.json'},{extra:['extra-fixture-arg']}]) {
    const {status,io,seen}=fakeOtherInstall(fixture);
    assert.throws(()=>coordinatorOwnerAlive(status,configPath,io),error=>
      !error.code&&/cannot verify the previous coordinator/.test(error.message));
    assert.ok(seen.every(([,signal])=>signal===0));
  }
});

test('hosting not wanted returns before identity or startup is consulted',async t=>{
  const coordinatorHome=wanted(t);
  const file=join(coordinatorHome,'host.json');
  const config=JSON.parse(fs.readFileSync(file,'utf8'));
  fs.writeFileSync(file,JSON.stringify({...config,host_wanted:false}));
  const never=()=>assert.fail('must not consult or start a host without saved intent');
  assert.deepEqual(await intent.resumeWantedHost({coordinatorHome,start:never,processExists:never}),
    {resumed:false,reason:'not_wanted'});
});

test('the same named refusal survives if a previous host is found during the start',async t=>{
  const coordinatorHome=wanted(t);
  const message='The recorded hosting program is '+oldEntry;
  const result=await intent.resumeWantedHost({
    coordinatorHome,
    processExists:()=>false,
    start(args){
      assert.deepEqual(args,['--resume','fixture-generation']);
      throw Object.assign(new Error(message),{code:PREVIOUS_COORDINATOR_OTHER_INSTALL});
    },
  });
  assert.deepEqual(result,{resumed:false,reason:'other_install',code:PREVIOUS_COORDINATOR_OTHER_INSTALL,message,olderCoordinator:null});
});

test('a coordinator that exits after the two observations is absence, not a named refusal',()=>{
  const {status,io}=fakeOtherInstall();
  let calls=0;
  io.probe=()=>{calls+=1;if(calls>=2)throw Object.assign(new Error('gone'),{code:'ESRCH'});};
  assert.equal(coordinatorOwnerAlive(status,configPath,io),false);
});
