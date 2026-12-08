// Exercise the post-stop migration boundary with a synthetic listener and a real local store.
import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID, sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import * as p from '../lib/protocol/index.mjs';
import {openDevice} from '../lib/v1/device.mjs';
import {ensureV1HostState, hostV1, provisionLocalCircle} from '../lib/v1/host.mjs';
import {provisionV1Store} from '../lib/v1/store.mjs';

import {captureCoordinatorOwner} from '../lib/v1/coordinator-owner.mjs';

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
    steward:await mkdtemp(join(tmpdir(), 'lan-post-stop-steward-')),
    host:await mkdtemp(join(tmpdir(), 'lan-post-stop-host-')),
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
  const start = async extra => hostV1({home:w.homes.host}, {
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
    ...extra,
  });
  const snapshot = () => ({
    config:readJson(paths.config), device:readJson(w.statePath), provisioning:readJson(w.provisioningPath),
    cache:readJson(w.cachePath), durable:durableRoster(dbPath),
  });
  return {paths, dbPath, start, stop, snapshot, counts:() => ({oldStops, starts, migrations})};
}

function recordedLegacyProcess(host, {mismatchedOwner = false} = {}) {
  // Exercise the actual identity check with synthetic observations of an owned process, never a real signal.
  const pid = 41001;
  const config = readJson(host.paths.config);
  const entry = fileURLToPath(new URL('../bin/sparekin-coordinator', import.meta.url));
  const stat = ['S', ...Array.from({length:18}, ()=>'0'), '12345'].join(' ');
  const identity = {
      platform:'linux',
      identityReadFile(file) {
        if (file === '/proc/sys/kernel/random/boot_id') return 'fixture-boot';
        if (file === '/proc/'+pid+'/stat') return pid+' (node) '+stat;
        if (file === '/proc/'+pid+'/cmdline') return [process.execPath,entry,'--host-config',host.paths.config,''].join('\0');
        throw new Error('unexpected identity read '+file);
      },
      identityOptions:{readlink(file) {
        if (file === '/proc/'+pid+'/ns/pid') return 'pid:[fixture]';
        if (file === '/proc/'+pid+'/exe') return process.execPath;
        throw new Error('unexpected identity link '+file);
      }},
  };
  const owner = captureCoordinatorOwner(pid, host.paths.config, {platform:identity.platform,
    readFile:identity.identityReadFile, ...identity.identityOptions});
  writeJson(config.status_path,{status:'listening',protocol_version:1,pid,port:config.port,public_url:LEGACY,
    owner:mismatchedOwner ? {...owner,start:'67890'} : owner});
  return {pid,identity};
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

test('an interruption after stopping but before coordinator commit leaves the old state and retries once', async t => {
  const w = await legacyCircle(t), host = setupHost(w), old = recordedLegacyProcess(host);
  const before = host.snapshot();
  const interruption = new Error('fixture interruption before first coordinator write');
  await assert.rejects(host.start({...old.identity, provision:async args => {
    assert.ok(args.migration);
    assert.deepEqual(host.counts(), {oldStops:1, starts:0, migrations:0});
    assert.deepEqual(host.snapshot(), before);
    throw interruption;
  }}), error => error === interruption);
  assert.deepEqual(host.snapshot(), before);
  const ready = await host.start(old.identity);
  assert.equal(ready.origin, HTTPS);
  assert.deepEqual(host.counts(), {oldStops:1, starts:1, migrations:1});
  assertMigrated(w, host);
});

test('an old process with a different owner incarnation is never stopped or allowed to move the circle', async t => {
  const w = await legacyCircle(t), host = setupHost(w), old = recordedLegacyProcess(host, {mismatchedOwner:true});
  const before = host.snapshot();
  await assert.rejects(host.start(old.identity), /cannot verify the previous coordinator process/i);
  assert.deepEqual(host.counts(), {oldStops:0, starts:0, migrations:0});
  assert.deepEqual(host.snapshot(), before);
});

test('an occupied old port after the stop returns prevents any migration write', async t => {
  const w = await legacyCircle(t), host = setupHost(w), old = recordedLegacyProcess(host);
  const before = host.snapshot();
  let probes = 0;
  await assert.rejects(host.start({...old.identity, portInUse:async () => { probes++; return true; }}),
    /port is still in use/i);
  assert.equal(probes, 2, 'initial probe then post-stop probe');
  assert.deepEqual(host.counts(), {oldStops:1, starts:0, migrations:0});
  assert.deepEqual(host.snapshot(), before);
});

test('a concurrent start while the old host is stopping cannot migrate a second time', {timeout:10_000}, async t => {
  const w = await legacyCircle(t), host = setupHost(w), old = recordedLegacyProcess(host);
  const before = host.snapshot();
  const stopping = Promise.withResolvers(), release = Promise.withResolvers();
  let stops = 0;
  const first = host.start({...old.identity, stopServer:async () => {
    stops++;
    stopping.resolve();
    await release.promise;
    await host.stop();
  }});
  try {
    await Promise.race([stopping.promise, first.then(() => assert.fail('host did not stop the old listener'))]);
    await assert.rejects(host.start(old.identity), {code:'lock_busy'});
    assert.deepEqual(host.snapshot(), before, 'neither start writes while stop is held');
  } finally {
    release.resolve();
    await first;
  }
  assert.equal(stops, 1);
  assert.deepEqual(host.counts(), {oldStops:0, starts:1, migrations:1});
  assertMigrated(w, host);
});
