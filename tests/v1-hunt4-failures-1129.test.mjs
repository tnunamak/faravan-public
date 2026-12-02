import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readState} from '../lib/v1/problem.mjs';
test('no confirmed membership is not an endless list spinner',()=>{
  assert.deepEqual(readState({hasMembership:false}),{kind:'no-membership'});
  assert.deepEqual(readState({hasMembership:false,loading:true}),{kind:'loading'});
  assert.deepEqual(readState({hasMembership:true}),{kind:'loading'});
});
