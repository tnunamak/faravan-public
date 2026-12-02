import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {writeSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OPS_BY_ID} from '../lib/v1/ops/registry.mjs';

// A person who starts hosting a circle on their own computer and has lending on expects their own computers to borrow
// without an accept card. Automatic lending needs a standing rule for the new circle, and the app only installs that
// default for circles it created itself. Starting hosting must offer the app the new circle too.
function fakeHost(result) {
  return (_runtime, _args, options) => {
    const child = new EventEmitter();
    child.pid = 515151; child.kill = () => true; child.unref = () => {};
    writeSync(options.stdio[1], JSON.stringify({schema_version: 1, type: 'host_ready', ...result}) + '\n');
    return child;
  };
}

test('hosting.start hands the circle it started to the app, so lending defaults to automatic', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hosting-default-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const hosted = [];
  const result = await OPS_BY_ID.get('hosting.start').handler(
    {home: dir, coordinatorHome: dir, spawnProcess: fakeHost({status: 'ready', circle_id: 'c1', circle_name: 'My circle'}),
      afterHosted: async started => { hosted.push(started.circle_id); }},
    {tunnel: 'lan'});
  assert.equal(result.circle_id, 'c1');
  assert.deepEqual(hosted, ['c1']);
});

test('a failure of the default never fails hosting', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hosting-default-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const result = await OPS_BY_ID.get('hosting.start').handler(
    {home: dir, coordinatorHome: dir, spawnProcess: fakeHost({status: 'ready', circle_id: 'c2'}),
      afterHosted: async () => { throw new Error('settings busy'); }},
    {tunnel: 'lan'});
  assert.equal(result.circle_id, 'c2');
});
