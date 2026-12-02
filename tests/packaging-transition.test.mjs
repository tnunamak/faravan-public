import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run = promisify(execFile);
const source = await readFile(new URL('../packaging/scripts/preinstall.sh', import.meta.url), 'utf8');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'faravan-transition-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const state = join(root, 'state'), payload = join(root, 'payload'), bin = join(root, 'bin');
  await mkdir(payload); await mkdir(bin);
  const script = join(root, 'preinst');
  await writeFile(script, source.replaceAll('/var/lib/faravan', state).replaceAll('/usr/lib/sparekin', payload));
  await writeFile(join(bin, 'dpkg-query'), '#!/bin/sh\nprintf "%s\\n" "$LEGACY_VERSION" "$LEGACY_DEPENDS" "$LEGACY_STATUS"\n', {mode:0o755});
  return {
    record:join(state, 'previous-package-version'),
    payload:version => writeFile(join(payload, 'VERSION'), version),
    call:(pkg, args, metadata={}) => run('sh', [script, ...args], {env:{...process.env, PATH:bin+':'+process.env.PATH, DPKG_MAINTSCRIPT_PACKAGE:pkg, LEGACY_VERSION:'', LEGACY_DEPENDS:'', LEGACY_STATUS:'', ...metadata}}),
  };
}

test('fresh transition does not mistake the newly unpacked payload for an existing install', async t => {
  const f = await fixture(t);
  await f.call('faravan', ['install']);
  await f.payload('0.1.0-preview.20261028.12\n');
  await f.call('sparekin', ['install']);
  assert.equal(await access(f.record).then(() => true, () => false), false);
});

test('transition-first upgrade records dpkg previous version before the legacy payload vanishes', async t => {
  const f = await fixture(t);
  await f.payload('0.1.0-preview.20261028.11\n');
  await f.call('sparekin', ['upgrade', '1:0.1.0~preview.20261028.11-1']);
  await f.payload('0.1.0-preview.20261028.12\n');
  await f.call('faravan', ['install'], {LEGACY_VERSION:'1:0.1.0~preview.20261028.12-1', LEGACY_DEPENDS:'faravan (= 1:0.1.0~preview.20261028.12-1)', LEGACY_STATUS:'install ok unpacked'});
  assert.equal((await readFile(f.record, 'utf8')).trim(), '1:0.1.0~preview.20261028.11-1');
});

test('faravan-first upgrade recognizes the legacy package even before a transition record exists', async t => {
  const f = await fixture(t);
  await f.payload('0.1.0-preview.20261028.11\n');
  await f.call('faravan', ['install'], {LEGACY_VERSION:'1:0.1.0~preview.20261028.11-1', LEGACY_DEPENDS:'', LEGACY_STATUS:'install ok installed'});
  assert.equal((await readFile(f.record, 'utf8')).trim(), '1:0.1.0~preview.20261028.11-1');
});
