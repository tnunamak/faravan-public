import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createAccountsApi} from '../lib/v1/accounts-http.mjs';
test('two retries of the same enrollment share one sign-in start', async () => {
  let release, calls=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const api=createAccountsApi({broker:{async enroll(){const id=++calls;await gate;
    return {ok:true,value:{flowId:'signin-'+id}};}}});
  const request={method:'POST',parts:['api','accounts'],
    input:{operationId:'retry-enrollment',providerId:'claude',label:'Work'}};
  const one=api.handle(request),two=api.handle(request);
  release();
  const responses=await Promise.all([one,two]);
  assert.equal(calls,1);
  assert.deepEqual(responses[0],responses[1]);
});
