import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {migrateProductHome} from '../lib/product-home-move.mjs';

function fixture(t, scenario) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'faravan-mac-move-'));
  t.after(() => fs.rmSync(home, {recursive:true,force:true}));
  const source = path.join(home,'old-profile'), destination = path.join(home,'new-profile');
  const oldSandbox = path.join(home,'old-sandbox'), newSandbox = path.join(home,'new-sandbox');
  const oldSignIn = path.join(oldSandbox,'.config','sbx','fixture.txt');
  const newSignIn = path.join(newSandbox,'.config','sbx','fixture.txt');
  fs.mkdirSync(path.dirname(oldSignIn),{recursive:true});
  fs.writeFileSync(oldSignIn,'synthetic sign-in');
  fs.mkdirSync(path.join(destination,'v1'),{recursive:true});
  fs.writeFileSync(path.join(destination,'v1','app-settings.json'),'{}');
  fs.writeFileSync(path.join(destination,'.faravan-data-moved'), JSON.stringify({
    version:1, source, destination, oldSandbox, newSandbox, archiveName:'earlier-preview-2026-11-29',
    entries:['v1'], phase:'preparing', shown:false,
  }));
  let stopped = false;
  const calls = [];
  const runSystemctl = (exec, args, opts) => {
    calls.push([exec,args[1],opts.env.HOME]);
    assert.equal(opts.env.HOME,oldSandbox);
    assert.equal(fs.existsSync(oldSignIn),true);
    assert.equal(fs.existsSync(newSignIn),false);
    if (scenario === 'missing') return {error:{code:'ENOENT'},status:null};
    if (args[1] === 'stop') { stopped = true; return {status:0,stdout:'Stopped daemon\n'}; }
    assert.equal(args[1],'status');
    const socket = path.join(scenario === 'other-home' ? newSandbox : oldSandbox,'daemon.sock');
    // The exact shape sbx 0.53.0 prints on macOS (observed on a real Mac): a bullet before "running", "(not connected)" when stopped.
    const down = stopped && scenario === 'ok';
    return {status:0,stdout:'Daemon\n  Status:  ' + (down ? 'stopped' : '● running') + '\n  Socket:  ' + socket + (down ? ' (not connected)' : '') + '\n'};
  };
  const migrate = () => migrateProductHome(destination,{home,platform:'darwin',env:{},runSystemctl});
  return {migrate,oldSignIn,newSignIn,oldSandbox,calls};
}
test('the Darwin move verifies the old HOME stopped before moving Docker sign-in', t => {
  const f=fixture(t,'ok');
  f.migrate();
  assert.deepEqual(f.calls.map(([,action,home])=>[action,home]),['status','stop','status'].map(action=>[action,f.oldSandbox]));
  assert.equal(fs.existsSync(f.oldSignIn),false);
  assert.equal(fs.readFileSync(f.newSignIn,'utf8'),'synthetic sign-in');
});
test('a Mac with no Docker Sandboxes installed still upgrades', t => {
  const f=fixture(t,'missing');
  f.migrate();
  assert.ok(f.calls.length>0 && f.calls.every(([,action])=>action==='status'));
  assert.equal(fs.readFileSync(f.newSignIn,'utf8'),'synthetic sign-in');
});
test('a Mac whose sbx is gone but whose old service socket remains keeps the Docker sign-in in place', t => {
  const f=fixture(t,'missing');
  const socket=path.join(f.oldSandbox,'Library','Application Support','com.docker.sandboxes','sandboxes','sandboxd','sandboxd.sock');
  fs.mkdirSync(path.dirname(socket),{recursive:true});fs.writeFileSync(socket,'');
  assert.throws(f.migrate,/Could not verify that the old Docker Sandboxes service is stopped/);
  assert.equal(fs.existsSync(f.oldSignIn),true);
  assert.equal(fs.existsSync(f.newSignIn),false);
});
for (const scenario of ['still-running','other-home']) {
  test('the Darwin move leaves Docker sign-in in place: ' + scenario, t => {
    const f=fixture(t,scenario);
    assert.throws(f.migrate,/Could not verify that the old Docker Sandboxes service is stopped/);
    assert.equal(fs.existsSync(f.oldSignIn),true);
    assert.equal(fs.existsSync(f.newSignIn),false);
    if (scenario === 'other-home') assert.ok(f.calls.every(([,action])=>action==='status'));
  });
}
