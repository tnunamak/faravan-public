import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHeartbeat} from '../lib/v1/heartbeat.mjs';

test('a quick stop and restart leaves just one heartbeat timer', async () => {
  let resume;
  const firstSnapshot = new Promise(resolve => { resume = resolve; });
  const intervals = new Set();
  const heartbeat = createHeartbeat({
    snapshot: () => firstSnapshot, send: async () => {},
    intervalMs: 20, deadlineMs: 25,
    setTimer(fn, ms) {
      const timer = {fn, ms};
      if (ms === 20) intervals.add(timer);
      return timer;
    },
    clearTimer(timer) { intervals.delete(timer); },
  });
  try {
    heartbeat.start();
    heartbeat.stop();
    heartbeat.start();
    const settled = heartbeat.beat();
    resume({state: 'fixture'});
    await settled;
    await Promise.resolve();
    assert.equal(intervals.size, 1);
  } finally { heartbeat.stop(); }
});
