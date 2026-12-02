import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compatEnv } from '../lib/compat/env.mjs';
import { configHome, saveJsonFile } from '../lib/local-state.mjs';
import { coordinatorHome } from '../lib/host.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRODUCT_ENV = /^(FARAVAN|SPAREKIN)_/;

// A synthetic HOME for each test, with every product variable cleared so nothing leaks in from the shell.
function syntheticHome(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'faravan-shim-'));
  const saved = { ...process.env };
  const clearProductEnv = () => { for (const name of Object.keys(process.env)) if (PRODUCT_ENV.test(name)) delete process.env[name]; };
  clearProductEnv();
  process.env.HOME = root;
  t.mock.method(os, 'homedir', () => root);
  t.after(() => {
    clearProductEnv();
    Object.assign(process.env, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test('bin/faravan is a relative symlink to the held bin/sparekin', () => {
  const link = path.join(ROOT, 'bin', 'faravan');
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(link), 'sparekin');
});

test('bin/faravan runs the same CLI as bin/sparekin', t => {
  const home = syntheticHome(t);
  const help = bin => execFileSync(process.execPath, [path.join(ROOT, 'bin', bin), '--help'], {
    env: { ...process.env, HOME: home }, encoding: 'utf8',
  });
  assert.equal(help('faravan'), help('sparekin'));
});

test('compatEnv reads the Faravan name first, then the Sparekin name, and treats empty values as unset', () => {
  const env = { FARAVAN_HOME: '/new', SPAREKIN_HOME: '/old', FARAVAN_NO_BROWSER: '', SPAREKIN_NO_BROWSER: '1' };
  assert.equal(compatEnv('HOME', env), '/new');
  assert.equal(compatEnv('NO_BROWSER', env), '1');
  assert.equal(compatEnv('MISSING', env), undefined);
});

test('configHome: a fresh machine resolves to ~/.faravan and creates nothing', t => {
  const home = syntheticHome(t);
  assert.equal(configHome(), path.join(home, '.faravan'));
  assert.equal(fs.existsSync(path.join(home, '.faravan')), false);
});

test('configHome: FARAVAN_HOME wins over SPAREKIN_HOME', t => {
  syntheticHome(t);
  process.env.SPAREKIN_HOME = '/legacy-home';
  process.env.FARAVAN_HOME = '/new-home';
  assert.equal(configHome(), '/new-home');
});

test('configHome: committed ~/.sparekin state beats an empty ~/.faravan, and neither is moved', t => {
  const home = syntheticHome(t);
  saveJsonFile(path.join(home, '.sparekin', 'v1', 'state.json'), { version: 1, circles: [{ id: 'circle-a' }] }, {base:home});
  saveJsonFile(path.join(home, '.faravan', 'v1', 'state.json'), { version: 1, circles: [] }, {base:home});
  const before = fs.readFileSync(path.join(home, '.sparekin', 'v1', 'state.json'), 'utf8');
  assert.equal(configHome(), path.join(home, '.sparekin'));
  assert.equal(fs.readFileSync(path.join(home, '.sparekin', 'v1', 'state.json'), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(home, '.faravan', 'v1', 'state.json')), true, 'the empty new home is left as it was');
});

test('configHome: committed ~/.faravan state is selected when no legacy home is populated', t => {
  const home = syntheticHome(t);
  saveJsonFile(path.join(home, '.faravan', 'v1', 'state.json'), { version: 1, circles: [{ id: 'circle-n' }] }, {base:home});
  saveJsonFile(path.join(home, '.sparekin', 'v1', 'state.json'), { version: 1, circles: [] }, {base:home});
  assert.equal(configHome(), path.join(home, '.faravan'));
});

test('configHome: two populated homes fail and name both, and neither is changed', t => {
  const home = syntheticHome(t);
  saveJsonFile(path.join(home, '.faravan', 'v1', 'state.json'), { version: 1, circles: [{ id: 'new' }] }, {base:home});
  saveJsonFile(path.join(home, '.sparekin', 'v1', 'state.json'), { version: 1, circles: [{ id: 'old' }] }, {base:home});
  const files = [path.join(home, '.faravan'), path.join(home, '.sparekin')].map(dir => path.join(dir, 'v1', 'state.json'));
  const before = files.map(file => fs.readFileSync(file, 'utf8'));
  assert.throws(() => configHome(), error => /conflict/i.test(error.message)
    && error.message.includes(path.join(home, '.sparekin')) && error.message.includes(path.join(home, '.faravan')));
  assert.deepEqual(files.map(file => fs.readFileSync(file, 'utf8')), before);
});

test('configHome: an existing ~/.sparekin with no committed state keeps its place', t => {
  const home = syntheticHome(t);
  fs.mkdirSync(path.join(home, '.sparekin', 'v1'), { recursive: true });
  fs.writeFileSync(path.join(home, '.sparekin', 'v1', 'device.pem'), 'key material');
  assert.equal(configHome(), path.join(home, '.sparekin'));
});

test('coordinatorHome: FARAVAN_HOME isolates the coordinator under the app home', t => {
  syntheticHome(t);
  process.env.FARAVAN_HOME = '/app-home';
  assert.equal(coordinatorHome(), path.join('/app-home', 'coordinator'));
});

test('coordinatorHome: FARAVAN_COORDINATOR_HOME wins over every other choice', t => {
  syntheticHome(t);
  process.env.SPAREKIN_HOME = '/legacy-app-home';
  process.env.FARAVAN_COORDINATOR_HOME = '/explicit-host';
  assert.equal(coordinatorHome(), '/explicit-host');
});

test('coordinatorHome: a fresh machine resolves to ~/.faravan/coordinator', t => {
  const home = syntheticHome(t);
  assert.equal(coordinatorHome(), path.join(home, '.faravan', 'coordinator'));
});
