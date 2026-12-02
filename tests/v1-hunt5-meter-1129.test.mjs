import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeStream } from '../lib/v1/lending-meter.mjs';

test('a usage update with no five-hour measurement does not claim zero usage', () => {
  const observedAt = Date.parse('2026-01-01T00:00:00.000Z');
  const resetsAt = '2026-01-01T05:00:00.000Z';
  const line = utilization => JSON.stringify({type: 'rate_limit_event',
    rate_limit_info: {unifiedWindows: {five_hour: {utilization, resetsAt}}}});
  assert.deepEqual(parseClaudeStream(line(null), {observedAt}).readings, []);
  assert.deepEqual(parseClaudeStream(line(0), {observedAt}).readings.map(row => row.used_pct), [0]);
});
