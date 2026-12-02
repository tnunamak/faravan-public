import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {configHome} from '../lib/local-state.mjs';
import {coordinatorHome} from '../lib/host.mjs';
import {startApp} from '../lib/v1/app.mjs';
import {openDevice} from '../lib/v1/device.mjs';
import {syntheticBackend} from './helpers/v1-app-fixture.mjs';

// Bug: an install whose device state is still in a legacy home hosted from <legacy home>/coordinator in the app, while
// the raw `faravan host` command used ~/.faravan/coordinator. A CLI stop then said "stopped" while the app's host ran,
// and a CLI start made a second, blank host. The app, the CLI and autostart (which starts the app) must agree.
const LEGACY_HOMES = [['.waspflow', 'federation'], ['.sparekin-friend-preview']];
const ENV = ['FARAVAN_HOME', 'SPAREKIN_HOME', 'FARAVAN_DATA_HOME', 'FARAVAN_COORDINATOR_HOME', 'SPAREKIN_COORDINATOR_HOME'];
const bin = fileURLToPath(new URL('../bin/sparekin', import.meta.url));

async function legacyInstall(t, parts) {
  const root = await mkdtemp(join(tmpdir(), 'spk-host-agree-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const saved = Object.fromEntries(['HOME', ...ENV].map(name => [name, process.env[name]]));
  for (const name of ENV) delete process.env[name];
  process.env.HOME = root;
  t.after(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  const app = join(root, ...parts);
  const device = await openDevice({home: app, ensureDefault: false});
  const circle = await device.createCircle('http://127.0.0.1:8787', {name: 'Legacy circle', publish: false});
  assert.equal(configHome(), app, 'the legacy home holds this device');
  // The child sees only what a login session or a plain shell has: no app or coordinator home is named.
  const env = Object.fromEntries(Object.entries({...process.env, HOME: root}).filter(([name]) => !ENV.includes(name)));
  const cli = args => new Promise(resolve => execFile(process.execPath, [bin, 'host', ...args], {env, encoding: 'utf8', timeout: 30000},
    (error, stdout, stderr) => resolve({code: error?.code ?? 0, stdout, stderr})));
  return {root, app, own: join(app, 'coordinator'), faravan: join(root, '.faravan', 'coordinator'), circle, cli};
}
async function hostConfig(dir, config) {
  await mkdir(dir, {recursive: true});
  await writeFile(join(dir, 'host.json'), JSON.stringify({schema_version: 1, protocol_version: 1, port: 47000 + Math.floor(Math.random() * 2000),
    status_path: join(dir, 'status.json'), reachability: {kind: 'url', publicUrl: 'http://127.0.0.1:8787'}, ...config}));
}
async function appRestartHome(f) {
  let seen;
  const started = new Promise(resolve => { seen = resolve; });
  const app = await startApp({home: configHome(), origin: null, port: 0, freshLending: 'off', adapters: [], updater: null, env: {},
    backendFactory: () => syntheticBackend(f.root), fetch: async () => { throw new Error('offline'); },
    startHost: async ctx => { seen(ctx.coordinatorHome); return {status: 'ready'}; }});
  try { return await Promise.race([started, new Promise((_, reject) => setTimeout(() => reject(new Error('the app did not restart the host')), 20000).unref())]); }
  finally { await app.close(); }
}

for (const parts of LEGACY_HOMES) {
  const name = '~/' + parts.join('/');
  test(`app start, then a raw CLI stop, act on the same host for a legacy ${name} install`, {timeout: 60000}, async t => {
    const f = await legacyInstall(t, parts);
    await hostConfig(f.own, {circle_id: f.circle.id, host_wanted: true});
    assert.equal(await appRestartHome(f), f.own, 'the app hosts beside its legacy data');
    const stop = await f.cli(['--stop', '--json']);
    assert.equal(JSON.parse(stop.stdout.trim().split('\n').at(-1)).type, 'host_stopped', stop.stdout + stop.stderr);
    assert.equal(JSON.parse(await readFile(join(f.own, 'host.json'), 'utf8')).host_wanted, false, 'the CLI stopped the app\'s host');
    assert.equal(existsSync(f.faravan), false, 'the CLI made no second coordinator home');
  });

  test(`a raw CLI start, then an app restart, use the same host for a legacy ${name} install`, {timeout: 60000}, async t => {
    const f = await legacyInstall(t, parts);
    // The tunnel is refused after the CLI has chosen its home and saved the host there, before any service starts.
    const start = await f.cli(['--circle-name', 'Legacy circle', '--tunnel', 'invalid', '--json']);
    assert.equal(start.code, 1);
    assert.equal(JSON.parse(start.stdout.trim()).code, 'invalid_input');
    assert.equal(existsSync(join(f.own, 'host.json')), true, 'the CLI saved its host beside the legacy data');
    assert.equal(existsSync(f.faravan), false);
    const saved = JSON.parse(await readFile(join(f.own, 'host.json'), 'utf8'));
    // As a completed start leaves it: the circle is hosted and wanted.
    await writeFile(join(f.own, 'host.json'), JSON.stringify({...saved, circle_id: f.circle.id, reachability: {kind: 'url', publicUrl: 'http://127.0.0.1:8787'}, host_wanted: true}));
    assert.equal(await appRestartHome(f), f.own);
    assert.equal(coordinatorHome(), f.own, 'with no home named, as autostart starts the app, the same home is chosen');
  });
}
