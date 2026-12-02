import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {migrateProductHome} from '../lib/product-home-move.mjs';

const relative = '.config/sbx';
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'faravan-parked-'));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  const source = path.join(home,'.faravan'), destination = path.join(home,'current');
  const initial = path.join(source,'sbx',relative);
  const archived = path.join(destination,'earlier-preview-2026-11-28','sbx',relative);
  const target = path.join(destination,'sbx',relative);
  fs.mkdirSync(path.join(source,'v1'),{recursive:true});
  fs.mkdirSync(initial,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(initial,'fixture'),'old synthetic sign-in');
  const move = () => migrateProductHome(destination,{home,platform:'linux',env:{},sandboxUserHome:null,now:()=>new Date('2026-11-28T12:00:00Z')});
  return {move,archived,target,parked:archived+'.faravan-moving'};
}
function interrupt(t, f, published) {
  const rename = fs.renameSync;
  fs.renameSync = (from,to) => {
    if (from === f.archived && to === f.target) throw Object.assign(new Error('different device fixture'),{code:'EXDEV'});
    if (from === f.target+'.faravan-incoming' && to === f.target) {
      if (published) rename(from,to);
      throw new Error('fixture interruption');
    }
    return rename(from,to);
  };
  try { assert.throws(f.move,/fixture interruption/); }
  finally { fs.renameSync = rename; }
  assert.ok(fs.existsSync(f.parked));
}
test('a different destination after parking preserves both sign-ins', t => {
  const f = fixture(t);
  interrupt(t,f,false);
  fs.mkdirSync(f.target,{recursive:true});
  fs.writeFileSync(path.join(f.target,'fixture'),'different synthetic sign-in');
  assert.throws(f.move,/does not match this move/);
  assert.equal(fs.readFileSync(path.join(f.parked,'fixture'),'utf8'),'old synthetic sign-in');
  assert.equal(fs.readFileSync(path.join(f.target,'fixture'),'utf8'),'different synthetic sign-in');
});
test('a crash after publication resumes and removes only the verified parked copy', t => {
  const f = fixture(t);
  interrupt(t,f,true);
  f.move();
  assert.equal(fs.existsSync(f.parked),false);
  assert.equal(fs.readFileSync(path.join(f.target,'fixture'),'utf8'),'old synthetic sign-in');
  assert.deepEqual(fs.readdirSync(f.target),['fixture']);
});
