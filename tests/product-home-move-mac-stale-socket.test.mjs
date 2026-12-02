import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {migrateProductHome} from '../lib/product-home-move.mjs';

function fixture(t) {
  // Avoid macOS's longer TMPDIR: AF_UNIX paths must fit in 103 bytes.
  const home=fs.mkdtempSync('/tmp/f-');
  const source=path.join(home,'a'),destination=path.join(home,'b');
  const oldSandbox=path.join(home,'s'),newSandbox=path.join(home,'n');
  const before=path.join(oldSandbox,'.config','sbx','fixture.txt');
  const after=path.join(newSandbox,'.config','sbx','fixture.txt');
  const socket=path.join(oldSandbox,'Library','Application Support','com.docker.sandboxes','sandboxes','sandboxd','sandboxd.sock');
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  assert.ok(Buffer.byteLength(socket)<=103);
  fs.mkdirSync(path.dirname(before),{recursive:true});
  fs.writeFileSync(before,'synthetic sign-in');
  fs.mkdirSync(path.dirname(socket),{recursive:true});
  fs.mkdirSync(path.join(destination,'v1'),{recursive:true});
  fs.writeFileSync(path.join(destination,'v1','app-settings.json'),'{}');
  fs.writeFileSync(path.join(destination,'.faravan-data-moved'),JSON.stringify({
    version:1,source,destination,oldSandbox,newSandbox,archiveName:'earlier-preview-2026-11-29',
    entries:['v1'],phase:'preparing',shown:false
  }));
  const runSystemctl=(_exe,args)=>{assert.deepEqual(args,['daemon','status']);return {error:{code:'ENOENT'},status:null};};
  return {before,after,socket,migrate:()=>migrateProductHome(destination,{home,platform:'darwin',env:{},runSystemctl})};
}

test('a stale file at the old socket does not block the Mac upgrade',{skip:process.platform==='win32'},t=>{
  const f=fixture(t);
  fs.writeFileSync(f.socket,'');
  f.migrate();
  assert.equal(fs.existsSync(f.before),false);
  assert.equal(fs.readFileSync(f.after,'utf8'),'synthetic sign-in');
});

test('a live old service keeps Docker sign-in in place',{skip:process.platform==='win32'},async t=>{
  const f=fixture(t),server=net.createServer(peer=>peer.destroy());
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(f.socket,resolve);});
    assert.throws(f.migrate,/Could not verify that the old Docker Sandboxes service is stopped/);
    assert.equal(fs.existsSync(f.before),true);
    assert.equal(fs.existsSync(f.after),false);
  } finally {if(server.listening)await new Promise(resolve=>server.close(resolve));}
});
