import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createJobMetaStore} from '../lib/v1/job-meta.mjs';
test('one damaged saved job does not hide a different job’s thread',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'faravan-job-thread-'));
  const digest='sha256:'+'a'.repeat(64),broken='sha256:'+'b'.repeat(64);
  try {
    await writeFile(join(dir,'job-meta.json'),JSON.stringify({
      [broken]:null,[digest]:{circle:'test-circle',title:'Review docs',submittedAt:'2026-01-01T00:00:00Z'}
    }));
    const rows=await createJobMetaStore(dir).thread(digest,'test-circle');
    assert.deepEqual(rows.map(row=>row.job_digest),[digest]);
    assert.equal(rows[0].title,'Review docs');
  } finally {await rm(dir,{recursive:true,force:true});}
});
