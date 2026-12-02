import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {migrateProductHome} from '../lib/product-home-move.mjs';
import {selectSbxHome} from '../lib/sbx-home.mjs';

const auth='.config/com.docker.sandboxes/com.docker.sandboxes-auth', sbx='.config/sbx';
function fixture(t) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'faravan-docker-move-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const source=path.join(home,'.faravan'), destination=path.join(home,'.local/share/Faravan');
  const options={home,platform:'linux',env:{},sandboxUserHome:null};
  const sandbox=dataHome=>selectSbxHome({home,dataHome,override:'',channelPlatform:'linux',channelEnv:{},userHome:null}).home;
  const old=sandbox(source), next=sandbox(destination);
  fs.mkdirSync(path.join(source,'v1'),{recursive:true});
  for(const dir of [auth,sbx]){
    fs.mkdirSync(path.join(old,dir,'nested'),{recursive:true,mode:0o700});
    fs.writeFileSync(path.join(old,dir,'nested','signin'),dir,{mode:0o600});
  }
  const archive=path.join(destination,'earlier-preview-2026-11-28',path.relative(source,old));
  return {destination,options:{...options,now:()=>new Date('2026-11-28T12:00:00Z')},old,next,archive};
}
function assertMoved(f) {
  for(const dir of [auth,sbx]) {
    assert.equal(fs.readFileSync(path.join(f.next,dir,'nested','signin'),'utf8'),dir);
    assert.equal(fs.statSync(path.join(f.next,dir)).mode&0o777,0o700);
    assert.equal(fs.statSync(path.join(f.next,dir,'nested')).mode&0o777,0o700);
    assert.equal(fs.existsSync(path.join(f.old,dir)),false);
    assert.equal(fs.existsSync(path.join(f.archive,dir)),false);
  }
}
test('moves both Docker sign-in directories with their private modes',t=>{
  const f=fixture(t);migrateProductHome(f.destination,f.options);assertMoved(f);
});
test('resuming after the first sign-in moved does not duplicate or lose it',t=>{
  const f=fixture(t),rename=fs.renameSync;
  let interrupted=false;
  fs.renameSync=(from,to)=>{
    if(!interrupted&&from===path.join(f.archive,sbx)&&to===path.join(f.next,sbx)){
      interrupted=true;throw Object.assign(Error('fixture interruption'),{code:'EIO'});
    }
    return rename(from,to);
  };
  try{assert.throws(()=>migrateProductHome(f.destination,f.options),/fixture interruption/);}
  finally{fs.renameSync=rename;}
  assert.ok(interrupted);
  assert.equal(migrateProductHome(f.destination,f.options),f.destination);
  assertMoved(f);
  assert.equal(migrateProductHome(f.destination,f.options),null);
});
