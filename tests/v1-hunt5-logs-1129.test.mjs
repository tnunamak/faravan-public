import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLendingLog } from '../lib/v1/lending-log.mjs';

test('the first complete receipt at the tail boundary remains visible', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'faravan-lending-log-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const at = '2026-01-02T00:00:00.000Z';
  const first = JSON.stringify({at, code: 'prepare_failed', phase: 'prepare'}) + '\n';
  const lastRow = {at: '2026-01-03T00:00:00.000Z', code: 'internal_error', phase: 'run', message: ''};
  const pad = 1024 * 1024 - Buffer.byteLength(first + JSON.stringify(lastRow) + '\n');
  lastRow.message = 'x'.repeat(pad);
  const prior = JSON.stringify({at: '2026-01-01T00:00:00.000Z', code: 'internal_error', phase: 'run'}) + '\n';
  await writeFile(join(dir, 'lending-errors.jsonl'), prior + first + JSON.stringify(lastRow) + '\n');
  assert.deepEqual((await readLendingLog(dir)).map(row => row.at), [lastRow.at, at]);
});
