import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import os, {tmpdir} from 'node:os';
import {join} from 'node:path';
import {configHome, saveJsonFile} from '../lib/local-state.mjs';
import {channelDataHome} from '../lib/channel-identity.mjs';

test('non-stable channel data homes follow each OS data directory', () => {
  const channel = {id:'preview', name:'Faravan Preview', dataFolder:'Faravan Preview', bundleId:'com.sparekin.preview.one', helperBundleId:'com.sparekin.preview.one.notify', launchAgentLabel:'com.sparekin.preview.one.agent', linuxPrefix:'faravan-preview-one'};
  assert.equal(channelDataHome({channel, platform:'darwin', home:'/Users/test'}), '/Users/test/Library/Application Support/Faravan Preview');
  assert.equal(channelDataHome({channel, platform:'linux', home:'/home/test', env:{}}), '/home/test/.local/share/Faravan Preview');
  assert.equal(channelDataHome({channel, platform:'linux', home:'/home/test', env:{XDG_DATA_HOME:'/data'} }), '/data/Faravan Preview');
  assert.equal(channelDataHome({channel, platform:'win32', home:'C:/Users/test', env:{LOCALAPPDATA:'C:/Users/test/AppData/Local'} }), 'C:\\Users\\test\\AppData\\Local\\Faravan Preview');
  assert.equal(channelDataHome({channel:{id:'stable', name:'Faravan', dataFolder:'.faravan', bundleId:'com.sparekin.app', helperBundleId:'com.sparekin.app.notify', launchAgentLabel:'com.sparekin.agent', linuxPrefix:'faravan'}, platform:'linux', home:'/home/test', env:{}}), null);
  assert.equal(channelDataHome({channel, platform:'win32', home:'C:/Users/test', env:{LOCALAPPDATA:'relative\\data'}}), 'C:\\Users\\test\\AppData\\Local\\Faravan Preview');
  assert.throws(() => channelDataHome({channel:{id:'preview', dataFolder:'Faravan Preview'}, platform:'linux'}), /complete channel identity/);
});

test('local state respects SPAREKIN_HOME at call time', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sparekin-state-home-'));
  const prior = process.env.SPAREKIN_HOME;
  try {
    process.env.SPAREKIN_HOME = directory;
    assert.equal(configHome(), directory);
  } finally {
    if (prior === undefined) delete process.env.SPAREKIN_HOME;
    else process.env.SPAREKIN_HOME = prior;
    await rm(directory, {recursive:true, force:true});
  }
});

function isolatedHomes(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'sparekin-state-selection-'));
  const prior = process.env.SPAREKIN_HOME;
  delete process.env.SPAREKIN_HOME;
  t.mock.method(os, 'homedir', () => root);
  t.after(() => {
    if (prior === undefined) delete process.env.SPAREKIN_HOME;
    else process.env.SPAREKIN_HOME = prior;
    fs.rmSync(root, {recursive:true, force:true});
  });
  return {
    current:join(root, '.sparekin'),
    legacy:join(root, '.waspflow', 'federation'),
    faravan:join(root, '.faravan'),
  };
}

function writeDeviceState(home, circles) {
  saveJsonFile(join(home, 'v1', 'state.json'), {version:1, circles}, {base:os.homedir()});
}

test('device home defaults to ~/.faravan when neither location has committed valid state', t => {
  const {faravan, legacy} = isolatedHomes(t);
  assert.equal(configHome(), faravan);
  assert.equal(fs.existsSync(faravan), false, 'selection must not create the default directory');
  fs.mkdirSync(join(legacy, 'v1'), {recursive:true});
  assert.equal(configHome(), faravan, 'an empty legacy directory is not committed state');
  fs.writeFileSync(join(legacy, 'v1', '.state.json.interrupted.tmp'), '{"version":1,"circles":[]}');
  assert.equal(configHome(), faravan, 'an interrupted temporary write is not committed state');
  for (const contents of ['{', 'null', '[]', '{}', '{"version":0,"circles":[]}', '{"version":1,"circles":{}}']) {
    fs.writeFileSync(join(legacy, 'v1', 'state.json'), contents);
    assert.throws(configHome, undefined, 'invalid legacy state must not authorize a fresh home');
    assert.equal(fs.readFileSync(join(legacy, 'v1', 'state.json'), 'utf8'), contents);
  }
});

test('an existing ~/.sparekin with nothing committed keeps its place (it may hold an uncommitted device key)', t => {
  const {current} = isolatedHomes(t);
  fs.mkdirSync(join(current, 'v1'), {recursive:true});
  fs.writeFileSync(join(current, 'v1', 'device.pem'), 'key material');
  assert.equal(configHome(), current);
});

test('committed legacy state survives empty current state; invalid current state refuses selection', t => {
  const {current, legacy} = isolatedHomes(t);
  writeDeviceState(legacy, [{id:'legacy-circle'}]);
  const before = fs.readFileSync(join(legacy, 'v1', 'state.json'), 'utf8');
  assert.equal(configHome(), legacy);
  fs.mkdirSync(join(current, 'coordinator'), {recursive:true});
  assert.equal(configHome(), legacy, 'host state alone must not move the device home');
  fs.mkdirSync(join(current, 'v1'), {recursive:true});
  assert.equal(configHome(), legacy, 'an empty current v1 directory must not shadow legacy state');
  for (const contents of ['{', 'null', '[]', '{}', '{"version":0,"circles":[]}', '{"version":1,"circles":{}}']) {
    fs.writeFileSync(join(current, 'v1', 'state.json'), contents);
    assert.throws(configHome, undefined, 'invalid current state is unknown, not permission to select older state');
    assert.equal(fs.readFileSync(join(current, 'v1', 'state.json'), 'utf8'), contents);
  }
  assert.equal(fs.readFileSync(join(legacy, 'v1', 'state.json'), 'utf8'), before);
});

test('committed current device state is selected without creating or moving legacy state', t => {
  const {current, legacy} = isolatedHomes(t);
  writeDeviceState(current, [{id:'current-circle'}]);
  const before = fs.readFileSync(join(current, 'v1', 'state.json'), 'utf8');
  assert.equal(configHome(), current);
  assert.equal(fs.existsSync(legacy), false);
  assert.equal(fs.readFileSync(join(current, 'v1', 'state.json'), 'utf8'), before);
});

test('two populated committed device homes fail clearly without changing either state', t => {
  const {current, legacy} = isolatedHomes(t);
  writeDeviceState(current, [{id:'current-circle'}]);
  writeDeviceState(legacy, [{id:'legacy-circle'}]);
  const before = [current, legacy].map(home => fs.readFileSync(join(home, 'v1', 'state.json'), 'utf8'));
  assert.throws(() => configHome(), error =>
    /conflict/i.test(error.message) && error.message.includes(current) && error.message.includes(legacy));
  assert.deepEqual([current, legacy].map(home => fs.readFileSync(join(home, 'v1', 'state.json'), 'utf8')), before);
  process.env.SPAREKIN_HOME = legacy;
  assert.equal(configHome(), legacy, 'an explicit home remains authoritative despite default-home conflicts');
});

test('empty valid device states do not shadow populated valid state', t => {
  const {current, legacy} = isolatedHomes(t);
  writeDeviceState(legacy, []);
  assert.equal(configHome(), legacy, 'one valid empty state is still committed state');
  writeDeviceState(current, []);
  writeDeviceState(legacy, [{id:'legacy-circle'}]);
  assert.equal(configHome(), legacy);
  writeDeviceState(current, [{id:'current-circle'}]);
  writeDeviceState(legacy, []);
  assert.equal(configHome(), current);
  writeDeviceState(current, []);
  assert.equal(configHome(), current, 'two empty valid states retain the current default');
});

test('a dangling legacy ancestor is unknown, not permission to select an empty home', t => {
  const {legacy, faravan} = isolatedHomes(t);
  const root = join(legacy, '../..'), volume = join(root, 'volume');
  const retained = join(root, 'offline-volume');
  writeDeviceState(join(volume, 'federation'), [{id:'retained-circle'}]);
  fs.symlinkSync(volume, join(legacy, '..'));
  writeDeviceState(faravan, []);
  const before = fs.readFileSync(join(faravan, 'v1/state.json'), 'utf8');
  fs.renameSync(volume, retained);
  assert.throws(() => configHome(), /ancestor|invalid/i);
  assert.equal(fs.readFileSync(join(faravan, 'v1/state.json'), 'utf8'), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(join(retained, 'federation/v1/state.json'), 'utf8')).circles, [{id:'retained-circle'}]);
  assert.equal(fs.lstatSync(join(legacy, '..')).isSymbolicLink(), true);
});

test('a valid legacy directory symlink still selects its committed state', t => {
  const {legacy, faravan} = isolatedHomes(t);
  const volume = join(legacy, '../../volume');
  writeDeviceState(join(volume, 'federation'), [{id:'retained-circle'}]);
  fs.symlinkSync(volume, join(legacy, '..'));
  writeDeviceState(faravan, []);
  assert.equal(configHome(), legacy);
});

test('local JSON state creates private directories and replaces complete private files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sparekin-state-json-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const file = join(directory, 'nested', 'state.json');
  saveJsonFile(file, {value:1}, {base:directory});
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(join(directory, 'nested'))).mode & 0o777, 0o700);
  saveJsonFile(file, {value:2}, {base:directory});
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {value:2});
  saveJsonFile(file, {public:true}, {mode:0o644, base:directory});
  assert.equal((await stat(file)).mode & 0o777, 0o644);
});

test('local JSON state preserves prior contents and cleans up after file sync failure', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sparekin-state-sync-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const file = join(directory, 'state.json');
  saveJsonFile(file, {value:'prior'}, {base:directory});
  const prior = await readFile(file, 'utf8');
  const failure = Object.assign(new Error('injected file sync failure'), {code:'EIO'});
  const originalSync = fs.fsyncSync;
  const sync = t.mock.method(fs, 'fsyncSync', fd => {
    if (fs.fstatSync(fd).isFile()) throw failure;
    return originalSync(fd);
  });
  try {
    assert.throws(() => saveJsonFile(file, {value:'next'}, {base:directory}), error => error === failure);
  } finally {
    sync.mock.restore();
  }
  assert.equal(await readFile(file, 'utf8'), prior);
  assert.deepEqual(fs.readdirSync(directory), ['state.json']);
});

test('overlapping local JSON saves use different private same-directory temp files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sparekin-state-overlap-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const file = join(directory, 'state.json');
  const rename = fs.renameSync;
  const temps = [];
  const hook = t.mock.method(fs, 'renameSync', (source, target) => {
    temps.push(source);
    assert.equal(join(source, '..'), directory);
    assert.equal(fs.statSync(source).mode & 0o777, 0o600);
    // Interleave a second save while the first still owns its temporary file.
    if (temps.length === 1) saveJsonFile(file, {value:'inner'}, {base:directory});
    return rename(source, target);
  });
  try {
    saveJsonFile(file, {value:'outer'}, {base:directory});
  } finally {
    hook.mock.restore();
  }
  assert.equal(temps.length, 2);
  assert.notEqual(temps[0], temps[1]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {value:'outer'});
  assert.deepEqual(fs.readdirSync(directory), ['state.json']);
});

test('local JSON state syncs and closes the file before rename, then syncs the directory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sparekin-state-order-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const events = [];
  const sync = fs.fsyncSync;
  const close = fs.closeSync;
  const rename = fs.renameSync;
  t.mock.method(fs, 'fsyncSync', fd => {
    events.push(fs.fstatSync(fd).isDirectory() ? 'sync directory' : 'sync file');
    return sync(fd);
  });
  t.mock.method(fs, 'closeSync', fd => {
    events.push(fs.fstatSync(fd).isDirectory() ? 'close directory' : 'close file');
    return close(fd);
  });
  t.mock.method(fs, 'renameSync', (...args) => {
    events.push('rename');
    return rename(...args);
  });
  saveJsonFile(join(directory, 'state.json'), {value:1}, {base:directory});
  assert.deepEqual(events.slice(-5), ['sync file', 'close file', 'rename', 'sync directory', 'close directory']);
  assert.ok(events.slice(0, -5).every((event, index) => event === (index % 2 ? 'close directory' : 'sync directory')));
});

test('local JSON directory sync propagates every failure after rename', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sparekin-state-dir-sync-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const file = join(directory, 'state.json');
  const sync = fs.fsyncSync;
  const rename = fs.renameSync;
  for (const code of ['EINVAL', 'EISDIR', 'EPERM', 'EIO']) {
    let renamed = false;
    const renameHook = t.mock.method(fs, 'renameSync', (...args) => {
      const result = rename(...args);
      renamed = true;
      return result;
    });
    const failure = Object.assign(new Error('injected ' + code), {code});
    const hook = t.mock.method(fs, 'fsyncSync', fd => {
      if (renamed && fs.fstatSync(fd).isDirectory()) throw failure;
      return sync(fd);
    });
    try {
      assert.throws(() => saveJsonFile(file, {code}, {base:directory}), error => error === failure);
    } finally {
      hook.mock.restore();
      renameHook.mock.restore();
    }
    // Rename has already committed even when directory durability is uncertain.
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {code});
    assert.deepEqual(fs.readdirSync(directory), ['state.json']);
  }
});

test('friend preview home is preserved and conflicts refuse without mutation', t => {
  const {current, faravan} = isolatedHomes(t);
  const preview = join(current, '..', '.sparekin-friend-preview');
  writeDeviceState(preview, [{id:'preview-circle'}]);
  const file = join(preview, 'v1', 'state.json');
  const before = fs.readFileSync(file);
  assert.equal(configHome(), preview);
  assert.equal(fs.existsSync(faravan), false);
  writeDeviceState(faravan, [{id:'other-circle'}]);
  assert.throws(configHome, /conflicting committed device state/);
  assert.deepEqual(fs.readFileSync(file), before);
});
