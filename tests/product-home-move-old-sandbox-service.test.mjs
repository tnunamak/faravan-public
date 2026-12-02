import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {migrateProductHome} from '../lib/product-home-move.mjs';
import {selectSbxHome} from '../lib/sbx-home.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'fm-'));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  const source = path.join(home,'.faravan'), destination = path.join(home,'current');
  const env = {XDG_DATA_HOME:path.join(home,'data')};
  const sandbox = dataHome => selectSbxHome({home,dataHome,channelPlatform:'linux',channelEnv:env,userHome:home}).home;
  const signIn = base => path.join(sandbox(base),'.config','sbx');
  const old = signIn(source), next = signIn(destination), id = 'a'.repeat(64);
  fs.mkdirSync(path.join(source,'v1'),{recursive:true});
  fs.mkdirSync(old,{recursive:true});
  fs.writeFileSync(path.join(old,'synthetic.txt'),'inert fixture');
  fs.writeFileSync(path.join(source,`sbx-daemon-owner-${'b'.repeat(64)}.json`),JSON.stringify({id,executable:'/fixture/sbx'}));
  const owned = `faravan-sbxd-${'c'.repeat(12)}-${id}.service`;
  const other = `faravan-sbxd-${'c'.repeat(12)}-${'d'.repeat(64)}.service`;
  const calls = [];
  let state = 'active', stopFails = false;
  const runSystemctl = (command,args) => {
    assert.equal(command,'systemctl'); assert.equal(args[0],'--user');
    if (args[1] === 'list-units') return {status:0,stdout:`${owned} loaded active running\n${other} loaded active running\n`};
    assert.equal(args.at(-1),owned,'unrelated unit stays untouched');
    if (args[1] === 'show') return {status:0,stdout:state + '\n'};
    assert.equal(args[1],'stop'); calls.push(args.at(-1));
    assert.equal(fs.existsSync(old),true,'stop precedes sign-in move');
    assert.equal(fs.existsSync(next),false);
    if (stopFails) return {status:1};
    state = 'inactive'; return {status:0};
  };
  const migrate = () => migrateProductHome(destination,{home,platform:'linux',env,sandboxUserHome:home,runSystemctl});
  return {migrate,old,next,calls,owned,failStop:value=>{stopFails=value;}};
}
test('stops only the recorded old service before moving Docker sign-in', t => {
  const f = fixture(t);
  f.migrate();
  assert.deepEqual(f.calls,[f.owned]);
  assert.equal(fs.existsSync(f.old),false);
  assert.equal(fs.readFileSync(path.join(f.next,'synthetic.txt'),'utf8'),'inert fixture');
});
test('failed stop leaves the old sign-in in place and the move can be retried', t => {
  const f = fixture(t);
  f.failStop(true);
  assert.throws(f.migrate,/Docker Sandboxes service is stopped/);
  assert.equal(fs.existsSync(f.old),true);
  assert.equal(fs.existsSync(f.next),false);
  f.failStop(false);
  f.migrate();
  assert.deepEqual(f.calls,[f.owned,f.owned]);
  assert.equal(fs.existsSync(f.next),true);
});
