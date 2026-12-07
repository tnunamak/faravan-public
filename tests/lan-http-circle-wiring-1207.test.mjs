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
import {randomUUID, sign, verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import * as p from '../lib/protocol/index.mjs';
import {pinnedFetch} from '../lib/circle-tls.mjs';
import {openDevice} from '../lib/v1/device.mjs';
import {ensureV1HostState, hostV1} from '../lib/v1/host.mjs';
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
  t.after(() => Promise.all(Object.values(homes).map(home => rm(home, {recursive:true, force:true}))));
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
  return {homes, route, routed, steward, member, rootKey, circle, e1, e2, cache, rootFingerprint, provisioningPath};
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

test('the legacy signing scheme is the earlier version\'s: it verifies the fixture, and today\'s protocol refuses that roster', () => {
  const env = fixture.current, publicKey = p.importPublicKey(env.payload.root_public_key);
  assert.equal(verify(null, signingBytes(env.payload), publicKey, Buffer.from(env.signature.value, 'base64url')), true);
  assert.equal(p.verifyLegacyLanRosterSignature(env).ok, true);
  assert.equal(p.verifyRoster(env, {rootFingerprint:env.signature.key_id, circle:env.payload.circle, now:() => Date.parse(env.payload.issued_at) / 1000}).ok, false);
});

test('a device holding the real earlier-version roster still lists the circle, and without the root key it never upgrades it', async t => {
  const home = await mkdtemp(join(tmpdir(), 'lan-wire-fixture-'));
  t.after(() => rm(home, {recursive:true, force:true}));
  const device = await openDevice({home, ensureDefault:false, origin:null, fetch:async () => { throw new Error('unexpected network'); }});
  const id = fixture.current.payload.circle;
  writeJson(join(home, 'v1', 'circles', id, 'roster.json'), {...fixture, highestAcceptedEpoch:2, highestAcceptedDigest:p.digest(fixture.current.payload)});
  const state = {version:1, circles:[{id, origin:LEGACY, pinnedRootFingerprint:fixture.current.signature.key_id, name:'Home', owned:true, lanMode:true,
    rosterMembershipVerified:true, rosterDigest:p.digest(fixture.current.payload)}], activeCircle:id};
  writeJson(join(home, 'v1', 'state.json'), state);
  const listed = await device.listCircles();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].origin, LEGACY);
  await assert.rejects(device.upgradeLegacyLanCircle(id), error => error.code === 'ENOENT' || /root key/.test(error.message),
    'no root key on this device: nothing is signed');
  assert.deepEqual(readJson(join(home, 'v1', 'state.json')), state, 'the circle record is unchanged');
  assert.equal(readJson(join(home, 'v1', 'circles', id, 'roster.json')).current.payload.coordinator, LEGACY);
});

test('steward host start upgrades the legacy circle to https; the member accepts the new roster over the pinned TLS connection', {timeout:60000}, async t => {
  const w = await legacyCircle(t);
  const dbPath = join(w.homes.host, 'v1', 'coordinator.sqlite');
  legacyStore(w, dbPath);
  const {config, paths} = ensureV1HostState({home:w.homes.host, port:8787});
  writeJson(paths.config, {...config, circle_id:w.circle, circle_ids:[w.circle], root_fingerprint:w.rootFingerprint,
    reachability:{kind:'lan', publicUrl:LEGACY}, v1_origin:LEGACY, provisioning_path:w.provisioningPath, host_wanted:true});
  // Before the steward moves, a member's listing still works with the stored legacy roster.
  assert.equal((await w.member.listCircles())[0].origin, LEGACY);

  let server;
  const stop = () => new Promise(resolve => { if (!server) return resolve(); server.closeAllConnections(); server.close(resolve); server = null; });
  t.after(stop);
  const seams = {
    portInUse:async () => false, freePort:async () => { throw new Error('unexpected port change'); }, processExists:() => false,
    networkInterfaces:() => ({lan:[{family:'IPv4', internal:false, address:'192.168.1.50'}]}),
    openDevice:options => openDevice({...options, home:w.homes.steward, fetch:(...args) => w.routed(...args)}),
    startServer:async hostConfig => {
      server = await startCoordinator({port:0, host:'127.0.0.1', v1:{dbPath, blobDir:join(w.homes.host, 'v1', 'blobs'),
        origin:hostConfig.v1_origin, deviceKey:w.steward.deviceKey, lanMode:true}});
      w.route.port = server.address().port;
      writeJson(hostConfig.status_path, {status:'listening', protocol_version:1, pid:process.pid, port:hostConfig.port, public_url:hostConfig.v1_origin});
      return {stop};
    },
    waitReady:async hostConfig => readJson(hostConfig.status_path),
  };
  const hosted = await hostV1({home:w.homes.host}, seams);
  assert.equal(hosted.origin, HTTPS);
  assert.equal(readJson(paths.config).v1_origin, HTTPS, 'the signed host config now names the https address');
  assert.equal(readJson(paths.config).reachability.publicUrl, HTTPS);

  // The steward's own records: same circle, same members, one epoch later, at https, served by this computer's key.
  const stewardCircle = w.steward.selectCircle(w.circle);
  assert.equal(stewardCircle.origin, HTTPS);
  assert.equal(stewardCircle.pinnedRootFingerprint, w.rootFingerprint);
  const upgraded = (await w.steward.rosterCache(w.circle).get()).current;
  assert.equal(upgraded.payload.epoch, 3);
  assert.equal(upgraded.payload.coordinator, HTTPS);
  assert.equal(upgraded.payload.lan_mode, true);
  assert.equal(upgraded.payload.coordinator_key_id, w.steward.keyId);
  assert.deepEqual(upgraded.payload.members, w.e2.payload.members, 'nobody is added or removed');
  assert.equal(upgraded.signature.key_id, w.rootFingerprint, 'the circle root signs it');
  const provisioning = readJson(w.provisioningPath);
  assert.equal(provisioning.origin, HTTPS);
  assert.equal(provisioning.roster.payload.epoch, 1);
  assert.equal(provisioning.roster.payload.coordinator, HTTPS);

  // The coordinator store moved with it, in place.
  await stop();
  const store = openV1Store({path:dbPath, origin:HTTPS});
  try {
    assert.equal(store.configuration().origin, HTTPS);
    assert.equal(store.configuration().epoch, 3);
  } finally { store.close(); }

  // A second start is an ordinary start: nothing is signed again.
  const again = await hostV1({home:w.homes.host}, seams);
  assert.equal(again.origin, HTTPS);
  assert.equal((await w.steward.rosterCache(w.circle).get()).current.payload.epoch, 3);

  // The member: no step for the person, the next roster refresh follows the circle to https.
  await w.member.refreshRoster(w.circle);
  const memberCircle = w.member.selectCircle(w.circle);
  assert.equal(memberCircle.origin, HTTPS);
  assert.equal(memberCircle.rosterMembershipVerified, true);
  const accepted = await w.member.rosterCache(w.circle).get();
  assert.equal(accepted.current.payload.epoch, 3);
  assert.equal(accepted.highestAcceptedDigest, p.digest(upgraded.payload));
  // And ordinary circle calls work at the new address.
  const host = await (await w.member.client(w.circle)).capabilities({refresh:true});
  assert.ok(Array.isArray(host.capabilities));
  await stop();
});

test('host start still refuses any other change of the signed address', async t => {
  const w = await legacyCircle(t, {coordinator:'http://192.168.1.181:8787'});
  const {config, paths} = ensureV1HostState({home:w.homes.host, port:8787});
  const saved = {...config, circle_id:w.circle, circle_ids:[w.circle], root_fingerprint:w.rootFingerprint,
    reachability:{kind:'lan', publicUrl:'http://192.168.1.181:8787'}, v1_origin:'http://192.168.1.181:8787', provisioning_path:w.provisioningPath};
  writeJson(paths.config, saved);
  const seams = {portInUse:async () => false, processExists:() => false,
    networkInterfaces:() => ({lan:[{family:'IPv4', internal:false, address:'192.168.1.50'}]}),
    openDevice:options => openDevice({...options, home:w.homes.steward, fetch:async () => { throw new Error('unexpected network'); }}),
    startServer:async () => { throw new Error('unexpected start'); }, waitReady:async () => null};
  await assert.rejects(hostV1({home:w.homes.host}, seams), /signed circle origin cannot change/);
  assert.equal(w.steward.selectCircle(w.circle).origin, 'http://192.168.1.181:8787');
  assert.equal((await w.steward.rosterCache(w.circle).get()).current.payload.epoch, 2, 'nothing was signed');
});

test('a public http address is never upgraded, by the steward or by a member', async t => {
  let calls = 0;
  const w = await legacyCircle(t, {coordinator:'http://8.8.8.8:8787', fetch:async () => { calls++; throw new Error('unexpected network'); }});
  assert.equal(await w.steward.upgradeLegacyLanCircle(w.circle), null);
  assert.equal(w.steward.selectCircle(w.circle).origin, 'http://8.8.8.8:8787');
  assert.equal((await w.steward.rosterCache(w.circle).get()).current.payload.epoch, 2);
  await assert.rejects(w.member.refreshRoster(w.circle));
  assert.equal(calls, 0, 'nothing is fetched from a public address');
  assert.equal(w.member.selectCircle(w.circle).origin, 'http://8.8.8.8:8787');
  assert.deepEqual(await w.member.rosterCache(w.circle).get(), w.cache);
});

test('the steward keeps the signed circle name, and refuses a legacy roster whose authority it cannot carry', async t => {
  const offline = async () => { throw new Error('unexpected network'); };
  const named = await legacyCircle(t, {fetch:offline, extra:{profile:{name:'Home lab', purpose:'Shared agents'}}});
  const upgraded = await named.steward.upgradeLegacyLanCircle(named.circle);
  assert.deepEqual(upgraded.payload.profile, {name:'Home lab', purpose:'Shared agents'});
  assert.equal(named.steward.selectCircle(named.circle).origin, HTTPS);
  assert.equal(await named.steward.upgradeLegacyLanCircle(named.circle), null, 'a second call has nothing to move');
  assert.equal((await named.steward.rosterCache(named.circle).get()).current.payload.epoch, 3);

  const governed = await legacyCircle(t, {fetch:offline});
  const cache = structuredClone(governed.cache);
  cache.current = legacySign({...cache.current.payload, governance:{state:'active'}}, governed.rootKey);
  cache.highestAcceptedDigest = p.digest(cache.current.payload);
  writeJson(join(governed.homes.steward, 'v1', 'circles', governed.circle, 'roster.json'), cache);
  await assert.rejects(governed.steward.upgradeLegacyLanCircle(governed.circle), /legacy_lan_authority_unsupported/);
  assert.equal(governed.steward.selectCircle(governed.circle).origin, LEGACY, 'nothing moved');
  assert.deepEqual(await governed.steward.rosterCache(governed.circle).get(), cache);
});

test('a member without the root key does not upgrade by itself', async t => {
  const w = await legacyCircle(t, {fetch:async () => { throw new Error('unexpected network'); }});
  await assert.rejects(w.member.upgradeLegacyLanCircle(w.circle), /not_owner/);
  assert.equal(w.member.selectCircle(w.circle).origin, LEGACY);
  assert.deepEqual(await w.member.rosterCache(w.circle).get(), w.cache);
});

// The member reads GET /roster from the https address. The served roster is real and root-signed; the transport stands
// in for TLS by answering only when the pin is the serving computer's key, as pinnedFetch does.
for (const [name, make, code] of [
  ['a different root', w => p.createRoster({circle:w.circle, epoch:3, members:w.e2.payload.members, issued_at:iso(nowSeconds() - 60),
    coordinator:HTTPS, lan_mode:true, coordinator_key_id:w.steward.keyId}, p.generateRootKeyPair().privateKey), /root_mismatch/],
  ['another address', w => p.createRoster({circle:w.circle, epoch:3, members:w.e2.payload.members, issued_at:iso(nowSeconds() - 60),
    coordinator:'https://192.168.1.181:8787', lan_mode:true, coordinator_key_id:w.steward.keyId}, w.rootKey), /wrong_origin/],
  ['an epoch that does not rise', w => p.createRoster({circle:w.circle, epoch:2, members:w.e2.payload.members, issued_at:iso(nowSeconds() - 60),
    coordinator:HTTPS, lan_mode:true, coordinator_key_id:w.steward.keyId}, w.rootKey), /roster_stale/],
  ['a coordinator key that is not the computer that answered', w => p.createRoster({circle:w.circle, epoch:3, members:w.e2.payload.members,
    issued_at:iso(nowSeconds() - 60), coordinator:HTTPS, lan_mode:true, coordinator_key_id:w.member.keyId}, w.rootKey), /tls_pin_mismatch/],
]) {
  test(`a member refuses the https roster from ${name}`, async t => {
    const served = {envelope:null}, holder = {w:null};
    const w = holder.w = await legacyCircle(t, {fetch:async (url, options) => {
      if (options.circleTls?.pin !== holder.w.steward.keyId) throw Object.assign(new Error('tls_pin_mismatch'), {code:'tls_pin_mismatch', peerKeyId:holder.w.steward.keyId});
      assert.ok(String(url).startsWith(HTTPS + '/v1/circles/'), 'only the https address of the same host and port is read');
      return new Response(p.canonicalize(served.envelope), {status:200, headers:{'content-type':'application/json'}});
    }});
    served.envelope = make(w);
    await assert.rejects(w.member.refreshRoster(w.circle), code);
    assert.equal(w.member.selectCircle(w.circle).origin, LEGACY, 'the circle record is unchanged');
    assert.deepEqual(await w.member.rosterCache(w.circle).get(), w.cache, 'the stored roster is unchanged');
  });
}

test('control: a member accepts the right https roster through the same transport', async t => {
  const holder = {w:null};
  const w = holder.w = await legacyCircle(t, {fetch:async (url, options) => {
    if (options.circleTls?.pin !== holder.w.steward.keyId) throw Object.assign(new Error('tls_pin_mismatch'), {code:'tls_pin_mismatch', peerKeyId:holder.w.steward.keyId});
    return new Response(p.canonicalize(holder.served), {status:200, headers:{'content-type':'application/json'}});
  }});
  holder.served = p.createRoster({circle:w.circle, epoch:3, members:w.e2.payload.members, issued_at:iso(nowSeconds() - 60),
    coordinator:HTTPS, lan_mode:true, coordinator_key_id:w.steward.keyId}, w.rootKey);
  await w.member.refreshRoster(w.circle);
  assert.equal(w.member.selectCircle(w.circle).origin, HTTPS);
  assert.equal((await w.member.rosterCache(w.circle).get()).current.payload.epoch, 3);
});
