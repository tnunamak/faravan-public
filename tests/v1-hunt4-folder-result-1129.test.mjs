import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createFolderService} from '../lib/v1/folders.mjs';
test('folder suggestions report a deadline spent on recent folders',async()=>{
  const home=await mkdtemp(join(tmpdir(),'faravan-folder-cut-'));
  try {
    let now=100;
    const service=createFolderService({home,budgetMs:5,now:()=>{const current=now;now+=5;return current;},
      recent:{get:()=>[home]},scan:async()=>({repos:[],truncated:false})});
    const result=await service.suggest();
    assert.deepEqual(result.repos,[]);
    assert.equal(result.recent[0].last_commit_at,null);
    assert.equal(result.truncated,true);
  } finally {await rm(home,{recursive:true,force:true});}
});
