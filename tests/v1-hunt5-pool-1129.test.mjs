import test from 'node:test';
import assert from 'node:assert/strict';
import { createLendingPool } from '../lib/v1/lending-pool.mjs';

test('a second offer is not admitted while the only configured machine slot is held', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const pool = createLendingPool({
    storage: {get: async () => ({accounts: {'codex:0': {pending: {attemptId: 'first'}}}}), set: async () => {}},
    policy: {enabled: true, lendingPolicy: {machineSlots: 1}},
    capacity: 4,
    adapters: [{spec: {harness_id: 'codex'}}],
    createLender: () => ({
      getState: () => ({status: 'idle'}),
      admits: () => null,
      start(signal) {
        started.resolve();
        return new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
      },
    }),
  });
  const running = pool.start(controller.signal);
  try {
    await Promise.race([started.promise, running.then(() => { throw new Error('pool exited before starting'); })]);
    assert.equal(pool.admits({requirements: {limits: {cpu: 1, memory_bytes: 1024}}}), 'machine_capacity');
  } finally { controller.abort(); await running; }
});
