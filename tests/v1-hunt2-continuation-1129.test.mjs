import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildHandoff} from '../lib/v1/continuation.mjs';

test('continuing a job never leaves half an emoji at a truncation boundary', () => {
  const prefix = 'a'.repeat(1799);
  const boundary = prefix + '😀 remaining context';
  const output = buildHandoff({
    prompt: boundary,
    transcript: JSON.stringify({type: 'result', result: boundary}),
    scan: () => ({ok: true}),
  });
  assert.equal(output.scan.status, 'passed');
  assert.equal(output.objective, prefix);
  assert.equal(output.latest_instruction, prefix);
  assert.equal(output.changes, prefix);
  assert.equal(output.agent_claims, prefix);
});
