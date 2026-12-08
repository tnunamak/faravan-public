// Crash recovery after the old LAN listener was stopped, before the first migration write.
import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID, sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import * as p from '../lib/protocol/index.mjs';
import {openDevice} from '../lib/v1/device.mjs';
import {ensureV1HostState, hostV1, provisionLocalCircle} from '../lib/v1/host.mjs';
import {provisionV1Store} from '../lib/v1/store.mjs';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/lan-http-legacy-roster-1207.json', import.meta.url), 'utf8'));
const LEGACY = 'http://192.168.1.50:8787', HTTPS = 'https://192.168.1.50:8787';
const nowSeconds = () => Math.floor(Date.now() / 1000);
const iso = s => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const signingBytes = payload => Buffer.concat([Buffer.from('sparekin/roster/v1\0'), Buffer.from(p.digest(payload).slice(7), 'hex')]);
const keyIdOf = key => p.fingerprint(p.exportPublicKey(key));

/** A roster signed the way the earlier version signed one (the protocol now refuses to sign an http LAN roster). */
function legacySign(payload, rootKey) {
  return {payload, signature:{algorithm:'Ed25519', key_id:keyIdOf(rootKey), value:sign(null, signingBytes(payload), rootKey).toString('base64url')}};
}
/** The fixture's exact payload shape with this test's circle, root, members and address. */
function legacyRoster({circle, epoch, members, rootKey, coordinator, issued, extra = {}}) {
  return legacySign({...fixture.current.payload, circle, coordinator, epoch, issued_at:iso(issued), valid_until:iso(issued + 7 * 86400),
    members, root_public_key:p.exportPublicKey(rootKey), ...extra}, rootKey);
}
const writeJson = (file, value) => { fs.mkdirSync(join(file, '..'), {recursive:true}); fs.writeFileSync(file, JSON.stringify(value), {mode:0o600}); };
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

async function legacyCircle(t) {
  const homes = {
    steward:await mkdtemp(join(tmpdir(), 'lan-owner-death-steward-')),
    host:await mkdtemp(join(tmpdir(), 'lan-owner-death-host-')),
  };
  const stops = [];
  t.after(async () => {
    await Promise.all(stops.map(stop => stop()));
    await Promise.all(Object.values(homes).map(home => rm(home, {recursive:true, force:true})));
  });
  const offline = async () => { throw new Error('unexpected network request'); };
  const steward = await openDevice({home:homes.steward, ensureDefault:false, origin:null, fetch:offline});
  const rootKey = p.generateRootKeyPair().privateKey, circle = randomUUID(), issued = nowSeconds() - 3600;
  const member = {device_name:'fixture steward', joined_epoch:1, key_id:steward.keyId, public_key:steward.publicKey};
  const e1 = legacyRoster({circle, epoch:1, members:[member], rootKey, coordinator:LEGACY, issued});
  const e2 = legacyRoster({circle, epoch:2, members:[member], rootKey, coordinator:LEGACY, issued:issued + 60});
  const rootFingerprint = keyIdOf(rootKey), circleDir = join(homes.steward, 'v1', 'circles', circle);
  const provisioningPath = join(circleDir, 'provisioning.json'), cachePath = join(circleDir, 'roster.json');
  const statePath = join(homes.steward, 'v1', 'state.json'), rosterDigest = p.digest(e2.payload);
  fs.mkdirSync(join(homes.steward, 'v1', 'roots'), {recursive:true});
  fs.writeFileSync(join(homes.steward, 'v1', 'roots', circle + '.pem'), rootKey.export({format:'pem', type:'pkcs8'}), {mode:0o600});
  writeJson(provisioningPath, {circle_id:circle, origin:LEGACY, root_fingerprint:rootFingerprint, roster:e1, lan_mode:true});
  writeJson(cachePath, {current:e2, history:[e1], highestAcceptedEpoch:2, highestAcceptedDigest:rosterDigest});
  writeJson(statePath, {version:1, activeCircle:circle, circles:[{
    id:circle, origin:LEGACY, pinnedRootFingerprint:rootFingerprint, name:'Fixture circle', lanMode:true,
    rosterMembershipVerified:true, rosterDigest, lifecycle:'active', owned:true, provisioningPath,
  }]});
  return {stops, homes, steward, rootKey, circle, e1, e2, rootFingerprint, provisioningPath, cachePath, statePath, offline};
}

/** The coordinator store the earlier version left: http origin, legacy rosters 1 and 2. */
function legacyStore(w, dbPath) {
  fs.mkdirSync(join(dbPath, '..'), {recursive:true});
  const bootstrap = p.createRoster({circle:w.circle, epoch:1, members:w.e1.payload.members, issued_at:w.e1.payload.issued_at,
    coordinator:HTTPS, lan_mode:true}, w.rootKey);
  provisionV1Store({path:dbPath, provisioning:{circle_id:w.circle, origin:HTTPS, root_fingerprint:w.rootFingerprint, roster:bootstrap, lan_mode:true}});
  const db = new DatabaseSync(dbPath);
  try {
    const config = JSON.parse(db.prepare("SELECT data FROM circle WHERE id='config'").get().data);
    db.prepare("UPDATE circle SET data=? WHERE id='config'").run(JSON.stringify({...config, origin:LEGACY, epoch:2, owner_device:w.steward.keyId}));
    const row = db.prepare('INSERT INTO rosters(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data');
    for (const e of [w.e1, w.e2]) row.run(String(e.payload.epoch), JSON.stringify({signed:e, digest:p.digest(e.payload), bytes:p.canonicalize(e)}));
  } finally { db.close(); }
}

function durableRoster(path) {
  const db = new DatabaseSync(path, {readOnly:true});
  try {
    const config = JSON.parse(db.prepare("SELECT data FROM circle WHERE id='config'").get().data);
    const row = JSON.parse(db.prepare("SELECT data FROM rosters WHERE id=?").get(String(config.epoch)).data);
    return {config, ...row};
  } finally { db.close(); }
}

function setupHost(w) {
  const {config, paths} = ensureV1HostState({home:w.homes.host, port:8787});
  const dbPath = join(w.homes.host, 'v1', 'coordinator.sqlite');
  legacyStore(w, dbPath);
  writeJson(paths.config, {...config, circle_id:w.circle, circle_ids:[w.circle], root_fingerprint:w.rootFingerprint,
    reachability:{kind:'lan', publicUrl:LEGACY}, v1_origin:LEGACY, provisioning_path:w.provisioningPath, host_wanted:true});
  let listening = true, oldStops = 0, starts = 0, migrations = 0;
  const stop = async () => { listening = false; };
  w.stops.push(stop);
  const start = async options => hostV1({home:w.homes.host, ...options}, {
    portInUse:async () => listening, processExists:() => listening,
    hostingApi:new Proxy({}, {get() { throw new Error("unexpected hosting API call"); }}),
    freePort:async () => { throw new Error('unexpected port change'); },
    networkInterfaces:() => ({lan:[{family:'IPv4', internal:false, address:'192.168.1.50'}]}),
    openDevice:async options => {
      const device = await openDevice({...options, home:w.homes.steward, fetch:w.offline});
      // Provision uses the real device/store. Only post-ready network publication/invites are simulated.
      return {...device, publishRoster:async id => {
        assert.equal(id, w.circle);
        assert.equal(durableRoster(dbPath).config.origin, HTTPS);
      }, createInviteLinks:async () => ({long:'fixture invite'})};
    },
    stopServer:async () => { oldStops++; await stop(); },
    provision:async args => {
      if (args.migration) migrations++;
      return provisionLocalCircle(args);
    },
    startServer:async hostConfig => {
      assert.equal(listening, false, 'do not start while the old listener occupies the port');
      starts++;
      listening = true;
      writeJson(hostConfig.status_path, {status:'listening',protocol_version:1,pid:process.pid,
        port:hostConfig.port, public_url:hostConfig.v1_origin});
      return {stop};
    },
    waitReady:async hostConfig => readJson(hostConfig.status_path),
  });
  const snapshot = () => ({
    config:readJson(paths.config), device:readJson(w.statePath), provisioning:readJson(w.provisioningPath),
    cache:readJson(w.cachePath), durable:durableRoster(dbPath),
  });
  return {paths, dbPath, start, stop, snapshot, counts:() => ({oldStops, starts, migrations})};
}

function assertMigrated(w, host) {
  const state = host.snapshot();
  assert.equal(state.config.v1_origin, HTTPS);
  assert.equal(state.config.reachability.publicUrl, HTTPS);
  assert.equal(state.device.circles.find(circle => circle.id === w.circle).origin, HTTPS);
  assert.equal(state.provisioning.origin, HTTPS);
  assert.equal(state.cache.current.payload.coordinator, HTTPS);
  assert.equal(state.cache.highestAcceptedEpoch, 3);
  assert.equal(state.durable.config.origin, HTTPS);
  assert.equal(state.durable.config.epoch, 3);
  assert.equal(state.cache.highestAcceptedDigest, state.durable.digest);
}

// Create the real, durable host-v1 ownership records in a disposable process.
async function leaveDeadOwner(t, home) {
  const lockPath = join(home, 'host-v1');
  const lockModule = new URL('../lib/v1/lock.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireProcessLockSync } from ${JSON.stringify(lockModule)};
    acquireProcessLockSync(process.argv[1]);
    process.send('locked');
    setInterval(() => {}, 1000);
  `, lockPath], {stdio:['ignore', 'ignore', 'inherit', 'ipc']});
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited; });
  const message = await Promise.race([
    once(child, 'message').then(([value]) => value),
    exited.then(([code, signal]) => assert.fail(`lock owner exited before acquiring: ${code}/${signal}`)),
  ]);
  assert.equal(message, 'locked');
  const records = lockPath + '.owners-v1';
  const entries = fs.readdirSync(records).sort();
  assert.equal(entries.length, 2);
  assert.ok(entries[0].endsWith('.choosing') && entries[1].endsWith('.ticket'));
  assert.equal(child.kill('SIGKILL'), true);
  assert.deepEqual(await exited, [null, 'SIGKILL']);
  assert.deepEqual(fs.readdirSync(records).sort(), entries, 'abrupt exit did not run the release callback');
  return records;
}

for (const [name, options] of [
  ['automatic resume', {resume:{stopGeneration:'fixture-stop-generation'}}],
  ['manual retry', {}],
]) {
  test(`${name} reclaims the departed LAN migration owner and advances exactly one epoch`, {timeout:25_000}, async t => {
    const w = await legacyCircle(t), host = setupHost(w);
    // Reproduce the exact durable boundary: old listener gone, old signed data
    // untouched, and the old launcher still recorded as owning host-v1.
    await host.stop();
    const beforeConfig = readJson(host.paths.config);
    writeJson(host.paths.config, {...beforeConfig, stop_generation:'fixture-stop-generation'});
    const before = host.snapshot();
    const lockRecords = await leaveDeadOwner(t, w.homes.host);
    assert.deepEqual(host.snapshot(), before, 'killing the launcher did not write migration state');
    assert.equal(before.durable.config.epoch, 2);
    assert.equal(before.config.v1_origin, LEGACY);

    const started = await host.start(options);
    assert.equal(started.origin, HTTPS);
    assert.deepEqual(host.counts(), {oldStops:0, starts:1, migrations:1});
    assertMigrated(w, host);
    assert.deepEqual(fs.readdirSync(lockRecords), [], 'dead owner and fresh owner records were both retired');

    const upgraded = host.snapshot();
    await host.stop();
    assert.equal((await host.start(options)).origin, HTTPS);
    assert.equal(host.counts().migrations, 1, 'reopening does not sign another upgrade');
    assert.equal(host.snapshot().durable.config.epoch, upgraded.durable.config.epoch);
    assert.equal(host.snapshot().durable.digest, upgraded.durable.digest);
  });
}
