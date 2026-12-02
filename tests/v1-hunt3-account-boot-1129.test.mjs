import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {legacyProviders} from '../lib/v1/lending-account-boot.mjs';
test('a new account meter row is not mistaken for a legacy singleton',async t=>{
  const root=await mkdtemp(join(tmpdir(),'account-boot-fixture-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const ledgerFile=join(root,'ledger.json');
  await writeFile(ledgerFile,JSON.stringify({accounts:{
    'claude:11111111-1111-4111-8111-111111111111':{},codex:{}
  }}));
  assert.deepEqual(legacyProviders({ledgerFile}),['codex']);
});
