import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {DockerSbxBackend} from '../lib/docker-backend.mjs';
import {createSbxRuntime} from '../lib/sbx-runtime.mjs';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

function fixture() {
  let clock = 0;
  const timers = new Map();
  const command = deferred();
  const job = deferred();
  const calls = [];
  const backend = new DockerSbxBackend({
    storage: {}, hostDisk: {},
    home: process.env.FEDERATION_TEST_HOME,
    monotonic: () => clock,
    deadlineTimers: {
      setTimeout(callback, ms) {
        const id = Symbol();
        timers.set(id, {at: clock + ms, callback});
        return id;
      },
      clearTimeout(id) { timers.delete(id); },
    },
    runCommand(args, {signal, timeout}) {
      calls.push({args, signal, timeout});
      return command.promise;
    },
  });
  const cancellations = [];
  // The fake sandbox is already authorized, with no external watchdog or storage.
  backend.assertActive = async () => {};
  backend.cancel = async handle => { cancellations.push({handle, at: clock}); };
  const handle = {
    sandbox_id: 'test-guard-stop',
    _sbxRuntime: createSbxRuntime({path: '/fake/sbx', fence() {}}),
    _execution: {guard_runtime: {node: '/fake/node', sha256: 'a'.repeat(64)}},
    _lending: {requested: new Set(), guard: {path: '/fake/guard', ctl: '/fake/ctl', running: job.promise}},
  };
  return {
    backend, handle, calls, cancellations, timers, command, job,
    async advance(to) {
      clock = to;
      for (const [id, timer] of timers) {
        if (timer.at > clock) continue;
        timers.delete(id);
        timer.callback();
      }
      await nextTurn();
    },
  };
}

test('a pending guard-stop command cannot consume the hard-stop deadline', async () => {
  const f = fixture();
  const stop = f.backend.requestStop(f.handle, 'owner', {answerMs: 500});
  try {
    await nextTurn();
    assert.equal(f.calls.length, 1);
    await f.advance(499);
    assert.equal(f.cancellations.length, 0);
    await f.advance(500);
    assert.deepEqual(f.cancellations.map(call => call.at), [500]);
    assert.equal(f.cancellations[0].handle, f.handle);
    assert.equal(f.calls[0].signal?.aborted, true);
    assert.deepEqual(await stop, {delivered: false, fallback: 'hard', reason: 'owner'});
  } finally {
    f.command.resolve({code: 1, stdout: '', stderr: ''});
    f.job.resolve(false);
    await stop;
  }
});

test('a successful but slow guard-stop command leaves only the remaining time for cessation', async () => {
  const f = fixture();
  const stop = f.backend.requestStop(f.handle, 'owner', {answerMs: 500});
  try {
    await f.advance(300);
    f.command.resolve({code: 0, stdout: '', stderr: ''});
    await nextTurn();
    await f.advance(499);
    assert.equal(f.cancellations.length, 0);
    await f.advance(500);
    assert.deepEqual(f.cancellations.map(call => call.at), [500]);
    assert.equal(f.cancellations[0].handle, f.handle);
    assert.deepEqual(await stop, {delivered: false, fallback: 'hard', reason: 'owner'});
  } finally {
    f.command.resolve({code: 1, stdout: '', stderr: ''});
    f.job.resolve(false);
    await stop;
  }
});

test('a clean guard exit before the deadline is delivered and clears the deadline timer', async () => {
  const f = fixture();
  let observed = 0;
  const stop = f.backend.requestStop(f.handle, 'owner', {answerMs: 500, onCessation: () => observed++});
  f.command.resolve({code: 0, stdout: '', stderr: ''});
  f.job.resolve(true);
  assert.deepEqual(await stop, {delivered: true, fallback: null, reason: 'owner'});
  assert.equal(observed, 1);
  assert.equal(f.cancellations.length, 0);
  assert.equal(f.timers.size, 0);
});
