import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {superviseSandboxDeadline} from '../lib/sandbox-deadline-supervisor.mjs';

for (const scenario of ['absent','present','unsettled','incomplete','replacement','before-deadline','unreadable']) {
  test('missing settled sandbox record: '+scenario, async t=>{
    const home=fs.mkdtempSync(path.join(os.tmpdir(),'deadline-settled-'));
    t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
    const recordPath=path.join(home,'fixture.json');
    const target={sandbox_id:'wf-1234567890abcdef',sbx_home:home,recordPath,
      deadline_at:1000,deadline_clock:{version:1,boot_id:'test',boot_at:1000}};
    const original={...target,_cleanupId:'11111111-1111-1111-1111-111111111111',
      owner_scope:'fixture',watch_generation:'original',create:'dispatched',create_settled:scenario!=='unsettled'};
    fs.writeFileSync(recordPath,JSON.stringify(original));
    const wait=Error('fixture kept supervising'), reports=[], commands=[];
    let at=0, pauses=0;
    const run=superviseSandboxDeadline(target,{
      originalRecord:original,clock:()=>({wall:at,boot_id:'test',boot_ms:at}),
      readRecord:()=>JSON.parse(fs.readFileSync(recordPath,'utf8')),
      proofStore:()=>({gone:()=>null}),publish:report=>reports.push(report),
      pause:async()=>{
        if (++pauses>1)throw wait;
        at=scenario==='before-deadline'?500:1000;
        if(scenario==='unreadable')fs.writeFileSync(recordPath,'not JSON');
        else fs.unlinkSync(recordPath);
      },
      run:async args=>{
        commands.push(args[0]);
        assert.deepEqual(args,['ls','--json']);
        if(scenario==='replacement')fs.writeFileSync(recordPath,JSON.stringify({...original,_cleanupId:'22222222-2222-2222-2222-222222222222'}));
        if(scenario==='incomplete')return {code:1,stdout:''};
        return {code:0,stdout:JSON.stringify(scenario==='present'?[{name:target.sandbox_id}]:[])};
      },
    });
    if(scenario==='absent'){
      await run;
      assert.deepEqual(commands,['ls']);
      assert.equal(reports.at(-1).state,'removed');
    }else{
      await assert.rejects(run,error=>error===wait);
      assert.equal(reports.some(report=>report.state==='removed'),false);
      if(['unsettled','before-deadline','unreadable'].includes(scenario))assert.deepEqual(commands,[]);
    }
  });
}
