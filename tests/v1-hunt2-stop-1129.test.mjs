import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createStopCheckCoordinator} from '../lib/v1/stop-check-coordinator.mjs';

test('a borrower who cancels while the existing stop receipt is rechecked stays cancelled', async () => {
  const controller = new AbortController();
  let reads = 0, reached, resume;
  const atFinalRead = new Promise(resolve => { reached = resolve; });
  const finishFinalRead = new Promise(resolve => { resume = resolve; });
  const coordinator = createStopCheckCoordinator({
    binding: async () => ({runtime: 'fixture'}),
    check: async () => assert.fail('existing evidence needs no new stop check'),
    store: {async current() {
      if (++reads === 2) { reached(); await finishFinalRead; }
      return {measured_at: 0};
    }},
  });
  try {
    const result = coordinator.ensure({signal: controller.signal});
    await atFinalRead;
    controller.abort();
    resume();
    assert.deepEqual(await result, {ok: false, reason: 'cancelled'});
  } finally { coordinator.close(); }
});
