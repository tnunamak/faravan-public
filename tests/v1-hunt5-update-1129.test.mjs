import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpdateService } from '../lib/v1/update-service.mjs';

test('canceling a manual update check restores the last known update status', async () => {
  const controller = new AbortController();
  const service = createUpdateService({
    currentVersion: '1.0.0',
    now: () => Date.parse('2026-01-01T00:00:00Z'),
    updater: {
      check: async () => ({current: '1.0.0', manifest: {version: '1.1.0', notes: ['Release note']}}),
    },
  });
  await service.check();
  const before = service.status();
  assert.equal(before.state, 'available');
  const checking = service.check({signal: controller.signal});
  assert.equal(service.status().state, 'checking');
  controller.abort();
  await assert.rejects(checking, {name: 'AbortError'});
  assert.deepEqual(service.status(), before);
});
