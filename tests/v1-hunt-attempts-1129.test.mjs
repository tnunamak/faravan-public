import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {attemptEvidenceFromState} from '../lib/v1/attempt-evidence.mjs';

test('an incomplete saved resource cannot hide all evidence for the attempt',()=>{
  const state={version:'1',attempts:[{id:'one',usage_unknown:'codex',resources:[
    null, {id:'weekly',duration_ms:604800000,baseline_used_micro:1000000,aggregate_used_micro:2000000}
  ]}]};
  const attempt=attemptEvidenceFromState(state,'one');
  assert.equal(attempt.attempt_id,'one');
  assert.equal(attempt.column_4.classification,'unknown');
  assert.ok(attempt.column_4.missing_bound_reasons.includes('invalid_window_key'));
  assert.equal(attempt.column_4.records[0].window_id,'weekly');
});
