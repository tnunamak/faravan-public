import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {borrowerRunRequest} from '../lib/v1/run-request.mjs';

test('choosing a harness retains that provider when another advertises the same model', () => {
  const offers = [{providerId:'anthropic',modelId:'fixture-model'}, {providerId:'claude',modelId:'fixture-model'}];
  const input = {harness:'claude-code-subscription',model:'fixture-model'};
  assert.deepEqual(borrowerRunRequest(input, offers).models, [{providerId:'claude',modelId:'fixture-model'}]);
  assert.deepEqual(borrowerRunRequest(input, offers.slice(0,1)).models, [{providerId:'claude',modelId:'fixture-model'}]);
});
