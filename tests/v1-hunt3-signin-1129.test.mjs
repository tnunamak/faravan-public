import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createSignin} from '../lib/v1/signin.mjs';
test('pruning a cancelled sign-in also releases its original and alias request IDs', async t => {
  let now = 1000;
  const startDocker = async () => ({status:'awaiting_browser',url:'https://example.invalid/',
    cancel(){},waitForCompletion:()=>new Promise(()=>{})});
  const sign = createSignin({now:()=>now,startDocker,backend:()=>({}),onComplete:()=>{}});
  t.after(()=>sign.close());
  const id = '00000000-0000-4000-8000-000000000103';
  const alias = '00000000-0000-4000-8000-000000000104';
  await sign.begin('docker',id);
  await sign.begin('docker',alias);
  sign.cancel(id);
  now += 11 * 60_000;
  await sign.begin('docker','00000000-0000-4000-8000-000000000105');
  assert.throws(()=>sign.get(id),{code:'not_found'});
  assert.throws(()=>sign.get(alias),{code:'not_found'});
});
