import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, symlink, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {actor, main} from '../scripts/bar-hosted-borrow.mjs';

// Use the identical installed-app journey with this checkout as the app payload.
// Only the provider and sandbox are synthetic; enrollment, admission and result delivery are real.
test('hosted borrower enrolls the lender account and applies its result', {timeout: 300000}, async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'fb-borrow-'));
  t.after(() => rm(scratch, {recursive: true, force: true}));
  const root = join(scratch, 'install');
  await mkdir(join(root, 'runtime', 'bin'), {recursive: true});
  await symlink(process.execPath, join(root, 'runtime', 'bin', 'node'));
  await symlink(fileURLToPath(new URL('../lib', import.meta.url)), join(root, 'lib'));
  await main([root, join(scratch, 'actors')]);
});

test('hosted fixture errors identify the actor and command without exposing the child stack', {timeout: 60000}, async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'fb-control-'));
  t.after(() => rm(scratch, {recursive: true, force: true}));
  const root = join(scratch, 'install');
  await mkdir(join(root, 'runtime', 'bin'), {recursive: true});
  await symlink(process.execPath, join(root, 'runtime', 'bin', 'node'));
  await symlink(fileURLToPath(new URL('../lib', import.meta.url)), join(root, 'lib'));
  const lender = await actor(root, scratch, 'lender');
  t.after(() => lender.stop());
  await assert.rejects(lender.control('unknown-fixture-command'), {
    message: 'lender fixture control unknown-fixture-command failed (Error)',
  });
  assert.equal((await lender.control('state')).runs, 0);
});
