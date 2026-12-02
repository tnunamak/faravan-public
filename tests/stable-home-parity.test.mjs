import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { configHome } from '../lib/local-state.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('stable home selection agrees between JavaScript and the Go tray', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'faravan-home-parity-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  // The suite may put TMPDIR on a noexec filesystem such as /dev/shm.
  const binaryDir = fs.mkdtempSync(path.join(root, 'tray', '.home-parity-'));
  t.after(() => fs.rmSync(binaryDir, { recursive: true, force: true }));
  const binary = path.join(binaryDir, process.platform === 'win32' ? 'probe.exe' : 'probe');
  const build = spawnSync('go', ['test', '-c', '-o', binary, './internal/faravantray'], {
    cwd: path.join(root, 'tray'), encoding: 'utf8', env: process.env,
  });
  assert.equal(build.status, 0, `Go probe build failed: ${build.error || build.stderr || build.stdout}`);

  const variables = ['HOME', 'USERPROFILE', 'FARAVAN_HOME', 'SPAREKIN_HOME', 'FARAVAN_DATA_HOME', 'XDG_DATA_HOME'];
  const saved = Object.fromEntries(variables.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const key of variables) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  const state = (home, candidate, circles) => {
    const dir = path.join(home, candidate, 'v1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ version: 1, circles }));
  };
  const cases = [
    ['fresh home', () => {}, '.faravan'],
    ['empty sparekin directory', home => fs.mkdirSync(path.join(home, '.sparekin')), '.sparekin'],
    ['uncommitted legacy directory', home => fs.mkdirSync(path.join(home, '.waspflow', 'federation'), { recursive: true }), '.faravan'],
    ['populated legacy beats empty sparekin', home => { state(home, '.sparekin', []); state(home, '.waspflow/federation', ['circle']); }, '.waspflow/federation'],
    ['populated faravan beats empty legacy', home => { state(home, '.waspflow/federation', []); state(home, '.faravan', ['circle']); }, '.faravan'],
    ['empty state order', home => { state(home, '.waspflow/federation', []); state(home, '.faravan', []); }, '.waspflow/federation'],
    ['populated conflict', home => { state(home, '.sparekin', ['a']); state(home, '.faravan', ['b']); }, null],
    ['invalid state blocks other candidate', home => { state(home, '.sparekin', ['a']); state(home, '.faravan', null); }, null],
    ['malformed state', home => { state(home, '.faravan', []); fs.writeFileSync(path.join(home, '.faravan/v1/state.json'), '{'); }, null],
    ['unreadable state', home => { state(home, '.faravan', []); fs.chmodSync(path.join(home, '.faravan/v1/state.json'), 0); }, null],
    ['state is a directory', home => fs.mkdirSync(path.join(home, '.faravan/v1/state.json'), { recursive: true }), null],
    ['invalid ancestor', home => fs.writeFileSync(path.join(home, '.waspflow'), 'file'), null],
    ['dangling ancestor', home => fs.symlinkSync(path.join(home, 'missing'), path.join(home, '.waspflow'), 'dir'), null],
    ['working ancestor link', home => { fs.mkdirSync(path.join(home, 'linked')); fs.symlinkSync(path.join(home, 'linked'), path.join(home, '.waspflow'), 'dir'); state(home, '.waspflow/federation', ['a']); }, '.waspflow/federation'],
    ['explicit home bypasses invalid state', home => fs.writeFileSync(path.join(home, '.waspflow'), 'file'), 'override', { FARAVAN_HOME: 'override' }],
    ['explicit home wins over data home', () => {}, 'override', { FARAVAN_HOME: 'override', FARAVAN_DATA_HOME: 'absolute' }],
    ['legacy override wins over data home', () => {}, 'legacy-override', { SPAREKIN_HOME: 'legacy-override', FARAVAN_DATA_HOME: 'absolute' }],
    ['explicit home bypasses invalid data home', () => {}, 'override', { FARAVAN_HOME: 'override', FARAVAN_DATA_HOME: 'relative' }],
    ['legacy override', () => {}, 'legacy-override', { SPAREKIN_HOME: 'legacy-override' }],
    ['explicit data home', home => fs.writeFileSync(path.join(home, '.waspflow'), 'file'), 'data', { FARAVAN_DATA_HOME: 'absolute' }],
    ['invalid data home', () => {}, null, { FARAVAN_DATA_HOME: 'relative' }],
  ];
  for (const [name, setup, expected, overrides = {}] of cases) {
    await t.test(name, t => {
      if (process.platform === 'win32' && (name === 'working ancestor link' || name === 'dangling ancestor')) {
        t.skip('creating directory symlinks may require Windows privileges');
        return;
      }
      const home = fs.mkdtempSync(path.join(temp, 'home-'));
      setup(home);
      if (name === 'unreadable state') {
        const file = path.join(home, '.faravan/v1/state.json');
        t.after(() => fs.chmodSync(file, 0o600));
        try { fs.readFileSync(file); t.skip('current user can read mode-000 files'); return; }
        catch (error) { if (error.code !== 'EACCES') throw error; }
      }
      for (const key of variables) delete process.env[key];
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      Object.assign(process.env, overrides);
      if (overrides.FARAVAN_DATA_HOME === 'absolute') process.env.FARAVAN_DATA_HOME = path.join(home, 'data');
      let js;
      try { js = { home: configHome(), error: false }; }
      catch { js = { home: '', error: true }; }
      const output = path.join(home, 'result.json');
      const go = spawnSync(binary, ['-test.run=^TestHomePathParityProbe$'], {
        encoding: 'utf8', env: { ...process.env, FARAVAN_HOME_PARITY_OUTPUT: output },
      });
      assert.equal(go.status, 0, `Go probe failed: ${go.error || go.stderr || go.stdout}`);
      assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), js);
      if (expected === null) assert.equal(js.error, true);
      else if (overrides.FARAVAN_HOME || overrides.SPAREKIN_HOME) assert.equal(js.home, expected);
      else assert.equal(js.home, path.join(home, expected));
    });
  }
});
