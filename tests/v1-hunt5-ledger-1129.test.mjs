import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLendingLedger } from '../lib/v1/lending-ledger.mjs';

test('a damaged account table is reported as a corrupt lending ledger', t => {
  const dir = mkdtempSync(join(tmpdir(), 'faravan-ledger-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'ledger.json');
  for (const accounts of [null, []]) {
    writeFileSync(file, JSON.stringify({schema_version: 1, accounts, entries: [], holds: []}));
    const ledger = createLendingLedger({file});
    assert.throws(() => ledger.snapshotForDisplay('codex'), {code: 'ledger_corrupt'});
  }
});
