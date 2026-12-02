import {click, flush, mount, resetPage, teardown} from './mounted.test-helper.mjs';
import test, {afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {h} from 'preact';
import {Lend} from './lend.jsx';
import {appFixture,browserApi,syntheticBackend,waitFor} from '../../../tests/helpers/v1-app-fixture.mjs';
import {createFakeRegistry} from '../../../lib/v1/providers/fixtures.mjs';

afterEach(teardown);

for (const carried of [false,true]) test('Lend signs into a usable Codex account '+(carried?'under its carried id':'on a fresh install'),{timeout:60000},async t=>{
  resetPage('#/lend');
  const f=await appFixture(t),home=await f.home('lender');
  const accountId='12345678-1234-4123-8123-123456789123';
  if (carried) {
    await mkdir(join(home,'v1'),{recursive:true});
    await writeFile(join(home,'v1','lending-accounts.json'),JSON.stringify({schema_version:1,accounts:[
      {id:accountId,provider:'codex',label:'Work Codex',enabled:true},
    ]}));
  }
  const backend=syntheticBackend(f.root);
  backend.prepareAccountRun=async()=>assert.fail('enrollment must not start a job');
  const accountProviders=createFakeRegistry({
    beginSignIn:async({accountId})=>({ok:true,value:{flowId:accountId,state:'waiting',presentation:{kind:'browser',url:'https://provider.invalid/sign-in'}}}),
  });
  // Use a model that receives the shipped Codex account defaults.
  const model='gpt-6-sol';
  accountProviders.getProvider('codex').value.descriptor.models[0].id=model;
  const options={backend,freshLending:'automatic',accountProviders,syntheticAccounts:false};
  const {lender,circle}=carried?{lender:await f.start('lender',options)}:await f.connect(options);
  const {app}=lender;
  const request=await browserApi(app);
  const api={get:path=>request('/api/'+path),post:(path,body)=>request('/api/'+path,{method:'POST',body})};
  const before=await api.get('accounts');
  assert.equal(before.accounts.length,carried?1:0);
  assert.ok(before.accounts.every(account=>account.authState==='signed_out'));
  await api.post('agents/codex',{useForLending:true});
  const agents=await waitFor(async()=>{
    const list=await api.get('agents');
    return list.some(a=>a.id==='codex'&&a.signedIn===true&&a.useForLending===true)?list:null;
  },'old Codex sign-in and automatic lending choice');
  if (circle) {
    await api.post('lending/on',{circle:circle.id});
    await waitFor(()=>app.lendingAdmission()==='no_accounts','the lender sees no execution account');
  }
  const homeStatus=await api.get('home');
  let refreshed=0;
  const view=await mount(h(Lend,{api,agents,lending:homeStatus.lending,data:{home:homeStatus,agents},
    circle:circle?.id,circles:circle?[circle]:[],members:[],setCircle(){},async refresh(){refreshed++;}}));
  const card=view.$('[aria-labelledby="agent-codex"]');
  assert.ok(card);
  const signIn=[...card.querySelectorAll('button')].find(button=>button.textContent.trim()==='Sign in to Codex');
  assert.ok(signIn,'a legacy sign-in does not hide the action to enroll an execution account');
  await click(signIn);
  const add=await waitFor(async()=>{await flush();return view.button('Start sign-in');},'account sign-in form');
  await click(add);
  const link=await waitFor(async()=>{await flush();return view.$('a[href="https://provider.invalid/sign-in"]');},'provider browser link');
  assert.ok(link);
  await click(view.button('Complete sign-in'));
  const signedIn=await waitFor(async()=>{
    await flush();
    return (await api.get('accounts')).accounts.find(account=>account.authState==='signed_in');
  },'execution enrollment through Lend');
  assert.equal(signedIn.providerId,'codex');
  assert.equal(signedIn.enabled,true);
  assert.equal(signedIn.modelPreferences[model]?.enabled,true,'the account has a model to offer');
  const connected=(await api.get('agents')).find(a=>a.id==='codex');
  assert.equal(connected.useForLending,true,'the existing lending choice stays on');
  assert.equal(connected.lendingAccount.signedIn,true);
  if (carried) {
    assert.equal(signedIn.id,accountId);
    assert.equal(signedIn.label,'Work Codex');
  }
  assert.equal((await api.get('accounts')).accounts.length,1);
  await waitFor(async()=>{await flush();return refreshed===1;},'Lend status refresh');
  if (circle) {
    await waitFor(()=>app.lendingAdmission()!=='no_accounts','the running lender sees the new account');
    assert.equal((await api.get('lending')).enabled,true);
  }
});
