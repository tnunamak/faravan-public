import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {applyForApp} from '../lib/v1/apply.mjs';
import {UsageError} from '../lib/v1/cli.mjs';
test('Add as a branch refuses a non-string branch with the normal invalid-name error', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'faravan-apply-'));
  t.after(() => rm(repo, {recursive:true,force:true}));
  execFileSync('git',['init','-q','--template=',repo]);
  await assert.rejects(applyForApp({repo,digest:'sha256:'+'1'.repeat(64),branch:42}),
    error => error instanceof UsageError && /not a valid branch name/.test(error.message));
});
