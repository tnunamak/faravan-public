import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {migrateProductHome} from '../lib/product-home-move.mjs';

for (const archived of [false,true]) test(`resume stops only the recorded old service (archived=${archived})`, t => {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'resume-docker-owner-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const destination=path.join(home,'current'),source=path.join(home,'.faravan');
  const archiveName='earlier-preview-2026-11-29',archive=path.join(destination,archiveName);
  const oldRecord='sbx-daemon-owner-'+ 'a'.repeat(64)+'.json';
  const newRecord='sbx-daemon-owner-'+ 'b'.repeat(64)+'.json';
  const id='c'.repeat(64), newer='d'.repeat(64);
  const unit=id=>`faravan-sbxd-${'e'.repeat(12)}-${id}.service`;
  const write=(base,file,id)=>fs.writeFileSync(path.join(base,file),JSON.stringify({id,executable:'/fixture/sbx'}));
  fs.mkdirSync(path.join(destination,'v1'),{recursive:true});
  fs.writeFileSync(path.join(destination,'v1','state.json'),JSON.stringify({version:1}));
  fs.writeFileSync(path.join(destination,'.faravan-data-moved'),JSON.stringify({
    version:1,phase:'preparing',source,destination,archiveName,entries:['v1',oldRecord],
    oldSandbox:path.join(home,'old-sbx'),newSandbox:path.join(home,'new-sbx'),
  }));
  write(destination,oldRecord,archived?newer:id);
  write(destination,newRecord,newer);
  if(archived){fs.mkdirSync(archive);write(archive,oldRecord,id);}
  const stopped=[];
  const runSystemctl=(command,args)=>{
    assert.equal(command,'systemctl');
    if(args[1]==='list-units')return {status:0,stdout:`${unit(id)} loaded active running\n${unit(newer)} loaded active running\n`};
    const name=args.at(-1);
    if(args[1]==='show')return {status:0,stdout:stopped.includes(name)?'inactive\n':'active\n'};
    assert.equal(args[1],'stop');
    stopped.push(name);
    return {status:0};
  };
  assert.equal(migrateProductHome(destination,{home,platform:'linux',env:{},runSystemctl}),destination);
  assert.deepEqual(stopped,[unit(id)]);
  assert.ok(fs.existsSync(path.join(destination,newRecord)));
});
