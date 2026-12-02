import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {proveDurableCessation} from '../lib/v1/durable-cessation.mjs';

test('a partial saved cleanup record reports unverified instead of rejecting',async()=>{
  const store={get:async()=>({pending:{owner_scope:'test-owner',sbx_home:'test-workspace',
    cessationVerified:{sbx_home:'test-workspace'}}})};
  assert.deepEqual(await proveDurableCessation({store,backend:{}}),
    {proven:false,attemptId:null,reason:'cessation_unverified'});
});

test('a complete saved cleanup proof remains sufficient',async()=>{
  const store={get:async()=>({pending:{owner_scope:'test-owner',sbx_home:'test-workspace',attemptId:'test-attempt',
    attempt:{attempt_id:'test-attempt',job_digest:'test-job',generation:1},
    cessationVerified:{sbx_home:'test-workspace',attemptId:'test-attempt',jobDigest:'test-job',generation:1}}})};
  assert.deepEqual(await proveDurableCessation({store,backend:{}}),{proven:true,attemptId:null});
});
