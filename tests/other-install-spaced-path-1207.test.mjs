import test from 'node:test';
import assert from 'node:assert/strict';
import {hostname} from 'node:os';
import {fileURLToPath} from 'node:url';
import {coordinatorOwnerAlive,PREVIOUS_COORDINATOR_OTHER_INSTALL} from '../lib/v1/coordinator-owner.mjs';

const pid=process.pid===43122?43123:43122;
const entry=fileURLToPath(new URL('../bin/sparekin-coordinator',import.meta.url));
const old='/synthetic/old/sparekin-coordinator';
const spaced='/synthetic/old install/sparekin-coordinator';
const config='/synthetic/new/config.json';
const spacedConfig='/synthetic/new install/config.json';
const state={boot:'darwin:fixture-boot',start:'12345',state:'live'};

function check({ownerConfig=config,argv,command,expected}) {
  const status={protocol_version:1,status:'listening',pid,owner:{
    version:1,platform:'darwin',host:hostname(),pid,boot:state.boot,namespace:null,start:state.start,config:ownerConfig,
  }};
  let targetPs=0;
  const io={platform:'darwin',
    execFile(program,args){
      const queried=Number(program==='/bin/ps'?args[2]:args[0]);
      assert.ok(queried===process.pid||queried===pid);
      if(program==='/bin/ps'){
        if(queried===pid)targetPs++;
        return queried===pid?command:'';
      }
      assert.ok(program.endsWith('/sparekin-process-identity'));
      return JSON.stringify(queried===pid&&argv!==undefined?{...state,argv}:state);
    },
    realpath:name=>name,
    probe(target,signal){assert.equal(target,pid);assert.equal(signal,0);},
  };
  if(expected===true) assert.equal(coordinatorOwnerAlive(status,ownerConfig,io),true);
  else assert.throws(()=>coordinatorOwnerAlive(status,ownerConfig,io),error=>expected?
    error.code===PREVIOUS_COORDINATOR_OTHER_INSTALL&&error.message.includes(JSON.stringify(expected)):
    !error.code&&/cannot verify the previous coordinator/.test(error.message));
  if(argv!==undefined)assert.equal(targetPs,0,'structured helper must not consult flattened target text');
}

test('preserves spaces in the runtime path',()=>{
  const argv=['/synthetic/runtime folder/node',old,'--host-config',config];
  check({argv,command:argv.join(' '),expected:old});
});
test('preserves spaces in the script without relying on flattened text',()=>{
  const argv=['/synthetic/node',spaced,'--host-config',config];
  check({argv,command:'',expected:spaced});
});
test('compares the full configuration path containing spaces',()=>{
  const argv=['/synthetic/runtime folder/node',spaced,'--host-config',spacedConfig];
  check({ownerConfig:spacedConfig,argv,command:argv.join(' '),expected:spaced});
});
test('does not confuse an extra argument with a spaced script path',()=>{
  const argv=['/synthetic/node','/synthetic/old','install/sparekin-coordinator','--host-config',config];
  check({argv,command:argv.join(' ')});
});
test('legacy same-install succeeds but flattened foreign identity is unverified',()=>{
  check({command:`${process.execPath} ${entry} --host-config ${config}`,expected:true});
  check({command:`/synthetic/node ${old} --host-config ${config}`});
});
test('malformed structured identity does not fall back',()=>{
  const command=`${process.execPath} ${entry} --host-config ${config}`;
  for(const argv of [null,'not-an-array',['/synthetic/node',old,'--host-config',null]]) check({argv,command});
});
