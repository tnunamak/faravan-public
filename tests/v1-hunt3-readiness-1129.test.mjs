import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lendingReadiness} from '../lib/v1/lending-readiness.mjs';
test('an exhausted Claude subscription is not described as paid API billing',()=>{
  const checks=lendingReadiness({signedIn:true,provider:'claude',accountLabel:'Work',
    requiredEvidence:{funding:{reason:'limit_reached'}}});
  const subscription=checks.find(row=>row.id==='subscription');
  assert.equal(subscription.state,'fail');
  assert.match(subscription.line,/Work has reached its subscription usage limit/);
  assert.doesNotMatch(subscription.line,/API billing/);
});
