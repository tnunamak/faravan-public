import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import { coordinatorHome } from '../lib/host.mjs';

function withHome(t, hostJson) {
  fs.mkdirSync(path.join(os.homedir(), '.tmp'), {recursive:true});
  const home = fs.mkdtempSync(path.join(os.homedir(), '.tmp', 'coord-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const saved = { HOME: process.env.HOME, C: process.env.SPAREKIN_COORDINATOR_HOME, S:process.env.SPAREKIN_HOME };
  process.env.HOME = home; delete process.env.SPAREKIN_COORDINATOR_HOME; delete process.env.SPAREKIN_HOME;
  t.after(() => {
    for (const [name, value] of Object.entries({
      HOME:saved.HOME, SPAREKIN_COORDINATOR_HOME:saved.C, SPAREKIN_HOME:saved.S,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const legacy = path.join(home, '.waspflow', 'federation-coordinator');
  if (hostJson) { fs.mkdirSync(legacy, { recursive: true }); fs.writeFileSync(path.join(legacy, 'host.json'), JSON.stringify(hostJson)); }
  return { current: path.join(home, '.sparekin', 'coordinator'), legacy, faravan: path.join(home, '.faravan', 'coordinator') };
}

test('a v0 host in the legacy directory is left alone: the default is ~/.faravan/coordinator', t => {
  const { faravan } = withHome(t, { schema_version: 1 });
  assert.equal(coordinatorHome(), faravan);
});

test('a preview v1 host in the legacy directory stays in use', t => {
  const { legacy } = withHome(t, { schema_version: 1, protocol_version: 1 });
  assert.equal(coordinatorHome(), legacy);
});

test('no committed host: the default is ~/.faravan/coordinator', t => {
  const { faravan } = withHome(t, null);
  assert.equal(coordinatorHome(), faravan);
});

test('a committed current v1 host is selected without changing its files', t => {
  const { current, legacy } = withHome(t, null);
  const config = JSON.stringify({protocol_version:1, circle:'current-circle'});
  fs.mkdirSync(current, {recursive:true});
  fs.writeFileSync(path.join(current, 'host.json'), config);
  assert.equal(coordinatorHome(), current);
  assert.equal(fs.readFileSync(path.join(current, 'host.json'), 'utf8'), config);
  assert.equal(fs.existsSync(legacy), false);
});

test('empty or invalid current host state does not shadow a committed legacy host', t => {
  const { current, legacy } = withHome(t, {protocol_version:1, circle:'legacy-circle'});
  fs.mkdirSync(current, {recursive:true});
  assert.equal(coordinatorHome(), legacy);
  for (const contents of ['{', 'null', '{}', '{"protocol_version":0}']) {
    fs.writeFileSync(path.join(current, 'host.json'), contents);
    assert.equal(coordinatorHome(), legacy);
    assert.equal(fs.readFileSync(path.join(current, 'host.json'), 'utf8'), contents);
    assert.equal(fs.existsSync(path.join(legacy, 'host.json')), true);
  }
});

test('conflicting committed host homes fail clearly and leave both homes intact', t => {
  const { current, legacy } = withHome(t, {protocol_version:1, circle:'legacy-circle'});
  fs.mkdirSync(current, {recursive:true});
  fs.writeFileSync(path.join(current, 'host.json'), JSON.stringify({protocol_version:1, circle:'current-circle'}));
  const before = [current, legacy].map(home => fs.readFileSync(path.join(home, 'host.json'), 'utf8'));
  assert.throws(() => coordinatorHome(), error =>
    /conflict/i.test(error.message) && error.message.includes(current) && error.message.includes(legacy));
  assert.deepEqual([current, legacy].map(home => fs.readFileSync(path.join(home, 'host.json'), 'utf8')), before);
  process.env.SPAREKIN_HOME = path.join(current, '..');
  assert.equal(coordinatorHome(), current, 'explicit app home remains isolated from legacy conflicts');
  process.env.SPAREKIN_COORDINATOR_HOME = legacy;
  assert.equal(coordinatorHome(), legacy, 'explicit coordinator home still takes precedence');
});

test('hosting a circle does not move a preview user\'s device home away from the legacy directory', async t => {
  const { configHome } = await import('../lib/local-state.mjs');
  const { ensureV1HostState } = await import('../lib/v1/host.mjs');
  withHome(t, null);
  const savedHome = process.env.SPAREKIN_HOME; delete process.env.SPAREKIN_HOME;
  t.after(() => { if (savedHome !== undefined) process.env.SPAREKIN_HOME = savedHome; });
  const legacy = path.join(os.homedir(), '.waspflow', 'federation');
  fs.mkdirSync(path.join(legacy, 'v1'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'v1', 'state.json'), JSON.stringify({version:1, circles:[{id:'legacy-circle'}]}));
  assert.equal(configHome(), legacy);
  ensureV1HostState({ home: coordinatorHome(), base:os.homedir(), port: 0, name: 'Test' });
  assert.equal(configHome(), legacy);
});

// Bug: the app hosted from <legacy app home>/coordinator while the raw CLI used ~/.faravan/coordinator, so a CLI stop
// reported "stopped" while the app's host ran, and a CLI start made a second, blank host.
test('CLI hosting uses the same coordinator home as the app for a legacy device home', t => {
  const {faravan}=withHome(t,null);
  const legacy=path.join(os.homedir(),'.waspflow','federation');
  fs.mkdirSync(path.join(legacy,'v1'),{recursive:true});
  fs.writeFileSync(path.join(legacy,'v1','state.json'),JSON.stringify({version:1,circles:[{id:'legacy-circle'}]}));
  // Reject the tunnel before starting a service, after exercising real CLI home admission.
  assert.throws(()=>execFileSync(process.execPath,[path.resolve('bin/sparekin'),'host','--circle-name','Test','--tunnel','invalid'],{
    encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:10000,
    env:{...process.env,FARAVAN_HOME:undefined,SPAREKIN_HOME:undefined,FARAVAN_COORDINATOR_HOME:undefined,SPAREKIN_COORDINATOR_HOME:undefined},
  }),error=>{
    assert.match(error.stderr,/^faravan: Choose public, private, or offer:<id> from Gozar\.$/m);
    return true;
  });
  assert.equal(fs.existsSync(path.join(legacy,'coordinator','host.json')),true);
  assert.equal(fs.existsSync(path.join(faravan,'host.json')),false);
  assert.equal(coordinatorHome(),path.join(legacy,'coordinator'));
  assert.equal(coordinatorHome({appHome:legacy}),path.join(legacy,'coordinator'),'the app, which passes its home, agrees');
});

// The app's own circles decide where it hosts them. The Mac app has no FARAVAN_HOME: its data folder comes from the
// channel (simulated here with FARAVAN_DATA_HOME), and its coordinator lives beside it, not in ~/.faravan/coordinator.
function appWithCircle(t, {env = 'FARAVAN_DATA_HOME'} = {}) {
  const {faravan} = withHome(t, null);
  const names = ['FARAVAN_HOME', 'FARAVAN_DATA_HOME', 'FARAVAN_COORDINATOR_HOME'];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  t.after(() => { for (const name of names) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; });
  const app = path.join(os.homedir(), 'Library', 'Application Support', 'Faravan Preview 20261028');
  fs.mkdirSync(path.join(app, 'v1'), {recursive:true});
  fs.writeFileSync(path.join(app, 'v1', 'state.json'), JSON.stringify({version:1, circles:[{id:'real-circle', owned:true}, {id:'joined', owned:false}]}));
  process.env[env] = app;
  const host = (dir, config) => { fs.mkdirSync(dir, {recursive:true}); fs.writeFileSync(path.join(dir, 'host.json'), JSON.stringify({schema_version:1, protocol_version:1, port:8787, ...config})); };
  return {app, own: path.join(app, 'coordinator'), faravan, host};
}

test('the Mac app hosts from its own data folder, not a blank ~/.faravan/coordinator', t => {
  const {own, faravan, host} = appWithCircle(t);
  host(own, {circle_id:'real-circle'});
  host(faravan, {circle_id:'other-circle'});
  assert.equal(coordinatorHome(), own);
});

test('a fresh app home starts its coordinator beside the app data, even when ~/.faravan/coordinator exists', t => {
  const {own, faravan, host} = appWithCircle(t, {env:'FARAVAN_HOME'});
  host(faravan, {});
  assert.equal(coordinatorHome(), own);
  assert.equal(coordinatorHome({appHome: path.join(os.homedir(), 'elsewhere')}), path.join(os.homedir(), 'elsewhere', 'coordinator'), 'a named app home wins over the environment');
});

test('a committed host that already serves one of the app\'s circles is adopted, not replaced by an empty one', t => {
  const {faravan, host} = appWithCircle(t);
  host(faravan, {circle_id:'first', circle_ids:['first', 'real-circle']});
  assert.equal(coordinatorHome(), faravan);
});

test('a host for a circle this app only joined, or never knew, is not adopted', t => {
  const {own, faravan, host} = appWithCircle(t);
  host(faravan, {circle_id:'joined'});
  assert.equal(coordinatorHome(), own);
});

test('two committed homes for the same app circle are refused and left unchanged; an explicit coordinator home still wins', t => {
  const {own, faravan, host} = appWithCircle(t);
  host(own, {circle_id:'real-circle'});
  host(faravan, {circle_id:'real-circle'});
  const before = [own, faravan].map(dir => fs.readFileSync(path.join(dir, 'host.json'), 'utf8'));
  assert.throws(() => coordinatorHome(), error => /conflict/i.test(error.message) && error.message.includes(own) && error.message.includes(faravan) && /FARAVAN_COORDINATOR_HOME/.test(error.message));
  assert.deepEqual([own, faravan].map(dir => fs.readFileSync(path.join(dir, 'host.json'), 'utf8')), before);
  process.env.FARAVAN_COORDINATOR_HOME = faravan;
  assert.equal(coordinatorHome(), faravan);
});
