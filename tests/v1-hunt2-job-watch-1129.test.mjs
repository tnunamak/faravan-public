import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createProgressReporter} from '../lib/v1/progress.mjs';

test('late progress never appends activity after a job has finished', async () => {
  const messages = [];
  const reporter = createProgressReporter({send: async entry => messages.push(entry), minIntervalMs: 0});
  await reporter.finish('done', 'Finished');
  reporter.feed(JSON.stringify({type: 'item.started', item: {type: 'command_execution'}}) + '\n');
  await reporter.stage('working', 5);
  await reporter.finish('done', 'Finished again');
  assert.deepEqual(messages, [{step: 'Finished', kind: 'done'}]);
});
