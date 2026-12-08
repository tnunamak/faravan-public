// Wiring for a home-network circle an earlier version made at an http:// address (see lan-http-circle-upgrade-1201).
// The steward's next host start signs the circle again at https on the same host and port, one epoch later, and moves
// its own records and the coordinator store with it. A member then reads that roster from the https address over the
// pinned TLS connection and accepts it the ordinary way. Real devices, a real coordinator store and a real TLS server;
// only the network address is routed to loopback. The legacy rosters are signed exactly as the earlier version signed
// them (the first test proves that scheme against the fixture), with this test's own root key.
import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID, sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import * as p from '../lib/protocol/index.mjs';
import {pinnedFetch} from '../lib/circle-tls.mjs';
import {openDevice} from '../lib/v1/device.mjs';
import {ensureV1HostState, hostV1, provisionLocalCircle} from '../lib/v1/host.mjs';
import {openV1Store, provisionV1Store} from '../lib/v1/store.mjs';
import {startCoordinator} from '../lib/coordinator.mjs';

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

/** Steward and member devices that hold a circle the way the earlier version left it on disk. */
async function legacyCircle(t, {coordinator = LEGACY, fetch, extra} = {}) {
  const homes = {steward:await mkdtemp(join(tmpdir(), 'lan-wire-steward-')), member:await mkdtemp(join(tmpdir(), 'lan-wire-member-')),
    host:await mkdtemp(join(tmpdir(), 'lan-wire-host-'))};
  const stops = [];
  // A host still serving would close against a deleted home, so every host stops before the homes go.
  t.after(async () => { await Promise.all(stops.map(stop => stop())); await Promise.all(Object.values(homes).map(home => rm(home, {recursive:true, force:true}))); });
  const route = {port:null};
  const routed = fetch ?? ((url, options) => pinnedFetch(String(url).replace(HTTPS, 'https://127.0.0.1:' + route.port), options, options.circleTls));
  const open = home => openDevice({home, ensureDefault:false, origin:null, fetch:(...args) => routed(...args)});
  const steward = await open(homes.steward), member = await open(homes.member);
  const rootKey = p.generateRootKeyPair().privateKey, circle = randomUUID(), issued = nowSeconds() - 3600;
  const entry = (device, joined_epoch, device_name) => ({device_name, joined_epoch, key_id:device.keyId, public_key:device.publicKey});
  const e1 = legacyRoster({circle, epoch:1, members:[entry(steward, 1, 'steward-laptop')], rootKey, coordinator, issued});
  const e2 = legacyRoster({circle, epoch:2, members:[entry(steward, 1, 'steward-laptop'), entry(member, 2, 'member-laptop')], rootKey, coordinator, issued:issued + 60, extra});
  const cache = {current:e2, history:[e1], highestAcceptedEpoch:2, highestAcceptedDigest:p.digest(e2.payload)};
  const rootFingerprint = keyIdOf(rootKey);
  const provisioningPath = join(homes.steward, 'v1', 'circles', circle, 'provisioning.json');
  const record = {id:circle, origin:coordinator, pinnedRootFingerprint:rootFingerprint, name:'Home', lanMode:true,
    rosterMembershipVerified:true, rosterDigest:cache.highestAcceptedDigest, lifecycle:'active'};
  fs.mkdirSync(join(homes.steward, 'v1', 'roots'), {recursive:true});
  fs.writeFileSync(join(homes.steward, 'v1', 'roots', circle + '.pem'), rootKey.export({format:'pem', type:'pkcs8'}), {mode:0o600});
  writeJson(provisioningPath, {circle_id:circle, origin:coordinator, root_fingerprint:rootFingerprint, roster:e1, lan_mode:true});
  for (const [home, extra] of [[homes.steward, {owned:true, provisioningPath}], [homes.member, {owned:false}]]) {
    writeJson(join(home, 'v1', 'circles', circle, 'roster.json'), cache);
    writeJson(join(home, 'v1', 'state.json'), {version:1, circles:[{...record, ...extra}], activeCircle:circle});
  }
  return {stops, homes, route, routed, steward, member, rootKey, circle, e1, e2, cache, rootFingerprint, provisioningPath};
}

/** The coordinator store the earlier version left: http origin, legacy rosters 1 and 2. */
function legacyStore(w, dbPath) {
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

function setupHost(w, t) {
  const {config, paths} = ensureV1HostState({home:w.homes.host, port:8787});
  const dbPath = join(w.homes.host, 'v1', 'coordinator.sqlite');
  legacyStore(w, dbPath);
  writeJson(paths.config, {...config, circle_id:w.circle, circle_ids:[w.circle], root_fingerprint:w.rootFingerprint,
    reachability:{kind:'lan', publicUrl:LEGACY}, v1_origin:LEGACY, provisioning_path:w.provisioningPath, host_wanted:true});
  let server;
  const stop = () => new Promise(resolve => { if (!server) return resolve(); server.closeAllConnections(); server.close(resolve); server=null; });
  w.stops.push(stop);
  const seams = {
    portInUse:async () => false, freePort:async () => {throw new Error('port change');}, processExists:() => false,
    networkInterfaces:() => ({lan:[{family:'IPv4', internal:false, address:'192.168.1.50'}]}),
    openDevice:options => openDevice({...options, home:w.homes.steward, fetch:(...args) => w.routed(...args)}),
    startServer:async hostConfig => {
      server=await startCoordinator({port:0, host:'127.0.0.1', v1:{dbPath, blobDir:join(w.homes.host,'v1','blobs'),
        origin:hostConfig.v1_origin, deviceKey:w.steward.deviceKey, lanMode:true}});
      w.route.port=server.address().port;
      writeJson(hostConfig.status_path,{status:'listening',protocol_version:1,pid:process.pid,port:hostConfig.port,public_url:hostConfig.v1_origin});
      return {stop};
    },
    waitReady:async hostConfig => readJson(hostConfig.status_path),
  };
  const start = extra => hostV1({home:w.homes.host},{...seams,...extra});
  const snapshot = () => [readJson(paths.config).v1_origin, w.steward.selectCircle(w.circle).origin,
    readJson(w.provisioningPath), readJson(join(w.homes.steward,'v1','circles',w.circle,'roster.json'))];
  return {dbPath,start,stop,snapshot};
}

test('migration signs from the durable membership when a legacy publish outlived the device cache', {timeout:60000}, async t => {
  const w=await legacyCircle(t), host=setupHost(w,t), extra=p.generateDeviceKeyPair();
  const members=[...w.e2.payload.members,{device_name:'retained member',joined_epoch:3,key_id:keyIdOf(extra.privateKey),public_key:p.exportPublicKey(extra.privateKey)}];
  const e3=legacySign({...w.e2.payload,epoch:3,members},w.rootKey);
  const db=new DatabaseSync(host.dbPath);
  try {
    const config=JSON.parse(db.prepare("SELECT data FROM circle WHERE id='config'").get().data);
    db.prepare("UPDATE circle SET data=? WHERE id='config'").run(JSON.stringify({...config,epoch:3}));
    db.prepare('INSERT INTO rosters(id,data) VALUES(?,?)').run('3',JSON.stringify({signed:e3,digest:p.digest(e3.payload),bytes:p.canonicalize(e3)}));
  } finally {db.close();}
  await host.start();
  const current=(await w.steward.rosterCache(w.circle).get()).current;
  assert.equal(current.payload.epoch,4);
  assert.deepEqual(current.payload.members,members);
  await host.stop(); await host.start();
  assert.equal((await w.steward.rosterCache(w.circle).get()).current.payload.epoch,4);
});

test('a failed coordinator provision leaves every announcing record legacy and can be retried', {timeout:60000}, async t => {
  const w=await legacyCircle(t), host=setupHost(w,t), legacy=host.snapshot();
  await assert.rejects(host.start({provision:async()=>{throw new Error('fixture rejected provision');}}), /fixture rejected provision/);
  assert.deepEqual(host.snapshot(),legacy);
  await host.start();
  assert.equal(host.snapshot()[0],HTTPS);
  assert.equal((await w.steward.rosterCache(w.circle).get()).current.payload.epoch,3);
});

test('pending roster publication pauses LAN migration without modifying local state', {timeout:60000}, async t => {
  const w=await legacyCircle(t), host=setupHost(w,t), legacy=host.snapshot();
  const uncommitted=legacySign({...w.e2.payload,epoch:3},w.rootKey);
  writeJson(join(w.homes.steward,'v1','circles',w.circle,'intents.json'),
    {'roster-publication':{kind:'roster',token:randomUUID(),envelope:uncommitted}});
  await assert.rejects(host.start(), error=>error.code==='legacy_lan_reconcile_pending'&&error.retryable===true);
  assert.deepEqual(host.snapshot(),legacy);
});

test('a durable store commit is resumed after interruption and does not increment the epoch again', {timeout:60000}, async t => {
  const w=await legacyCircle(t), host=setupHost(w,t), legacy=host.snapshot();
  await assert.rejects(host.start({provision:async args=>{
    await provisionLocalCircle(args);
    throw new Error('fixture interrupted after database commit');
  }}), /fixture interrupted after database commit/);
  assert.deepEqual(host.snapshot(),legacy);
  await host.start();
  assert.equal(host.snapshot()[0],HTTPS);
  assert.equal((await w.steward.rosterCache(w.circle).get()).current.payload.epoch,3);
});
