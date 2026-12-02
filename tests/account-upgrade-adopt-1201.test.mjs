// An upgrading lender keeps their agent accounts by name, signed out, and signs in once; no token is copied or invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, readFile, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAccountStore} from '../lib/v1/accounts.mjs';
import {adoptLegacyAccounts} from '../lib/v1/account-upgrade.mjs';

const legacy={schema_version:1,accounts:[
  {id:'455d4ba1-deac-456c-93f9-8bcb6a8ec258',provider:'claude',label:'claude',enabled:true,created_at:1,legacy_provider:'claude'},
  {id:'b0531c98-946d-4c2c-94fd-9e725b2658ed',provider:'codex',label:'codex',enabled:true,created_at:2,legacy_provider:'codex'}]};

test('legacy accounts become signed-out store records, once, without touching the old file',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'upgrade-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'lending-accounts.json');await writeFile(file,JSON.stringify(legacy));
  const before=await readFile(file,'utf8');
  const store=createAccountStore({directory:join(dir,'accounts')});
  assert.equal(Object.keys(store.read().records).length,0,'control: the store starts empty');
  const first=await adoptLegacyAccounts({directory:dir,store});
  assert.equal(first.length,2);
  const records=Object.values(store.read().records);
  assert.deepEqual(records.map(r=>[r.providerId,r.label,r.authState]).sort(),[['claude','claude','signed_out'],['codex','codex','signed_out']]);
  assert.ok(records.every(r=>r.secret===undefined&&r.secretRef===undefined),'no credential is created or copied');
  assert.deepEqual(await adoptLegacyAccounts({directory:dir,store}),[],'a second run adds nothing');
  assert.equal(Object.keys(store.read().records).length,2);
  assert.equal(await readFile(file,'utf8'),before,'the old file is unchanged');
  assert.deepEqual((await readdir(join(dir,'accounts','account-vault'))).length,0,'nothing was written to the vault');
});

test('a data home with no legacy file adopts nothing',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'upgrade-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=createAccountStore({directory:join(dir,'accounts')});
  assert.deepEqual(await adoptLegacyAccounts({directory:dir,store}),[]);
});

test('signing in again fills the carried-over account instead of adding a second one',async t=>{
  const {createAccountBroker}=await import('../lib/v1/account-broker.mjs');
  const dir=await mkdtemp(join(tmpdir(),'upgrade-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'lending-accounts.json'),JSON.stringify(legacy));
  const store=createAccountStore({directory:join(dir,'accounts')});
  await adoptLegacyAccounts({directory:dir,store});
  const adapter={descriptor:{refreshKind:'none',usageKind:'remote',nativeUnits:[],models:[]},
    beginSignIn:async()=>({ok:true,value:{flowId:'flow-1'}}),
    finishSignIn:async()=>({ok:true,value:{subjectId:'subj',expiresAtMs:null,secret:{credential:{access:'a',refresh:'r',expires:1},subjectId:'subj'}}}),
    cancelSignIn:async()=>({ok:true})};
  const providers={getProvider:()=>({ok:true,value:adapter}),listProviders:()=>[adapter]};
  const broker=createAccountBroker({store,providers,clock:Date.now,proxy:{dispatch:async()=>({ok:false})},authority:{verify:async()=>({ok:false})}});
  const before=Object.values(store.read().records).find(r=>r.providerId==='codex');
  assert.equal((await broker.enroll({providerId:'codex',label:'codex'})).ok,true);
  const done=await broker.complete({flowId:'flow-1',answer:'x'});
  assert.equal(done.ok,true,JSON.stringify(done));
  const records=Object.values(store.read().records);
  assert.equal(records.length,2,'no second account was added');
  const codex=records.find(r=>r.providerId==='codex');
  assert.equal(codex.id,before.id);assert.equal(codex.label,'codex');assert.equal(codex.authState,'signed_in');
});

test('every enabled legacy account is carried over, and a removed one is not brought back',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'upgrade-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const two={schema_version:1,accounts:[...legacy.accounts,
    {id:'11111111-1111-4111-8111-111111111111',provider:'claude',label:'work',enabled:true,created_at:3,legacy_provider:'claude'}]};
  await writeFile(join(dir,'lending-accounts.json'),JSON.stringify(two));
  const store=createAccountStore({directory:join(dir,'accounts')});
  assert.equal((await adoptLegacyAccounts({directory:dir,store})).length,3,'two Claude accounts both survive the upgrade');
  await store.transaction(state=>{delete state.records['11111111-1111-4111-8111-111111111111'];});
  assert.deepEqual(await adoptLegacyAccounts({directory:dir,store}),[],'the next start does not restore it');
  assert.equal(Object.keys(store.read().records).length,2);
});
