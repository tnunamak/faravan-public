import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {runV1Command} from '../lib/v1/cli.mjs';

const script=fileURLToPath(import.meta.url);
if(process.argv[2]==='fixture') {
  process.exitCode=await runV1Command(['app'],{
    home:process.argv[3],freshLending:'off',diskSweep:false,
    backendFactory:()=>({probeCapabilities:async()=>({ready:false,checks:[]})}),
    onApp(app){process.send({origin:app.origin,handoff:app.handoffUrl()});
      app.server.once('close',()=>{if(process.connected)process.disconnect();});},
  });
  if(process.exitCode&&process.connected)process.disconnect();
} else {
  async function stopApp(t,stop) {
    const home=await mkdtemp(join(tmpdir(),'faravan-stop-test-'));
    const child=fork(script,['fixture',home],{execArgv:[],stdio:['ignore','ignore','pipe','ipc'],
      env:{...process.env,HOME:home,XDG_CONFIG_HOME:home,XDG_STATE_HOME:home,SPAREKIN_HOME:home,
        SPAREKIN_NO_BROWSER:'1',SPAREKIN_NO_UPDATE:'1',SPAREKIN_RESIDENT_AUTOSTART:'0'}});
    const closed=once(child,'close');let stderr='';
    child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
    t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
      await closed.catch(()=>{});await rm(home,{recursive:true,force:true});});
    const [ready]=await Promise.race([once(child,'message'),closed.then(()=>{throw Error(stderr);})]);
    await stop(child,ready);
    assert.deepEqual(await closed,[0,null]);
    return stderr.split('\n').flatMap(line=>{try{const e=JSON.parse(line);return e?.event==='app_stop'?[e]:[];}catch{return [];}});
  }
  for(const signal of ['SIGTERM','SIGINT'])test('one stop cause for '+signal,{timeout:30_000},async t=>{
    const events=await stopApp(t,child=>assert.equal(child.kill(signal),true));
    assert.deepEqual(events,[{event:'app_stop',cause:'signal',signal}]);
  });
  test('one stop cause for an accepted tray shutdown',{timeout:30_000},async t=>{
    const events=await stopApp(t,async(_child,{origin,handoff})=>{
      const session=await fetch(handoff,{redirect:'manual'});
      assert.equal(session.status,302);
      const cookie=session.headers.get('set-cookie')?.split(';',1)[0];assert.ok(cookie);
      const response=await fetch(origin+'/api/shutdown',{method:'POST',headers:{
        origin,cookie,'content-type':'application/json','faravan-surface':'tray',
      },body:'{}'});
      assert.equal(response.status,202);assert.deepEqual(await response.json(),{shuttingDown:true});
    });
    assert.deepEqual(events,[{event:'app_stop',cause:'api_shutdown',surface:'tray'}]);
  });
}
