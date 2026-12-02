import test from 'node:test';
import assert from 'node:assert/strict';
import { runJob } from '../lib/v1/run.mjs';

test('attaching with an already aborted signal does not poll job status', async () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  let requests = 0;
  const exit = await runJob(['--attach', digest, '--json', '--timeout', '0'], {
    signal: AbortSignal.abort(),
    device: {},
    operations: {
      resolve: async () => ({digest, circle: 'friends'}),
      get: async () => { requests++; throw new Error('status polling should not start'); },
    },
    stdout: {write() {}},
    stderr: {write() {}},
  });
  assert.equal(requests, 0);
  assert.equal(exit, 130);
});
