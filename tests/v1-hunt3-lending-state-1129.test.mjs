import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {effectiveState} from '../lib/v1/lending-state.mjs';
test('a Stop requested during preparation is visible before the job launches',()=>{
  const state=effectiveState({intent:'off',current:'test-attempt',launched:false,stopping:true});
  assert.equal(state.intent.state,'off');
  assert.equal(state.execution.state,'stopping');
  assert.equal(state.execution.job,'test-attempt');
  assert.match(state.headline,/Stop requested/);
});
