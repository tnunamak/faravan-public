import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTIVITY_BIN_MS, createLendingActivity } from '../lib/v1/lending-activity.mjs';

test('a failed write does not discard the next identical activity reading', t => {
  const dir = mkdtempSync(join(tmpdir(), 'faravan-activity-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'activity.json');
  mkdirSync(file);
  const activity = createLendingActivity({file, now: () => ACTIVITY_BIN_MS});
  assert.equal(activity.observe(true), false);
  rmSync(file, {recursive: true});
  assert.equal(activity.observe(true), true);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).bins, [[1, 1]]);
});
