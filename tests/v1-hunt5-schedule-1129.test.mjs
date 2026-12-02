import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWindowMemory } from '../lib/v1/lending-window-memory.mjs';

test('an invalid on-disk window table is not treated as a fresh complete reading', t => {
  const dir = mkdtempSync(join(tmpdir(), 'faravan-window-memory-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'lending-window-memory.json');
  const saved = JSON.stringify({schema_version: 1, accounts: {codex: {windows: []}}});
  writeFileSync(file, saved);
  const memory = createWindowMemory({file});
  assert.deepEqual(memory.check('codex', [{id: 'codex:300', duration_ms: 18_000_000}], 1_800_000_000_000),
    {refuse: 'lending_window_memory_unreadable'});
  assert.equal(readFileSync(file, 'utf8'), saved);
});
