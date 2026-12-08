import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHolds} from '../lib/v1/blockers.mjs';
// Synthetic: an enabled agent whose account is held only because lending is not running.
test('a lending_off hold does not claim to wait for a quota reading', () => {
  const holds = accountHolds({
    agents: [{id: 'claude-code-subscription', useForLending: true}],
    accounts: [{provider: 'claude', id: 'a', decision: {admitted: false, reason: 'lending_off', code: 'lending_off'}}],
  });
  if (holds.length) { assert.doesNotMatch(holds[0].message, /quota reading/); assert.match(holds[0].message, /Lending is not running/); }
  else assert.fail('expected a hold');
});
