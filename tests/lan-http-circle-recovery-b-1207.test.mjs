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
import {fileURLToPath} from 'node:url';
import {lanHttpsOrigin} from '../lib/protocol/legacy-lan.mjs';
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
  const route = {port:null, byCircle:new Map()};
  const routed = fetch ?? ((url, options) => {
    const path = new URL(url).pathname;
    const circleId = /^\/v1\/circles\/([^/]+)/u.exec(path)?.[1];
    return pinnedFetch(String(url).replace(HTTPS, 'https://127.0.0.1:' + (route.byCircle.get(circleId) ?? route.port)), options, options.circleTls);
  });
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

function setupHost(w, t) {
  const {config, paths} = ensureV1HostState({home:w.homes.host, port:8787});
  const dbPath = join(w.homes.host, 'v1', 'coordinator.sqlite');
  legacyStore(w, dbPath);
  writeJson(paths.config, {...config, circle_id:w.circle, circle_ids:[w.circle], root_fingerprint:w.rootFingerprint,
    reachability:{kind:'lan', publicUrl:LEGACY}, v1_origin:LEGACY, provisioning_path:w.provisioningPath, host_wanted:true});
  const servers = [], extras = [];
  const stop = async () => {
    await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
      server.closeAllConnections();
      server.close(resolve);
    })));
    w.route.byCircle.clear();
  };
  w.stops.push(stop);
  const seams = {
    portInUse:async () => false, freePort:async () => {throw new Error('port change');}, processExists:() => false,
    networkInterfaces:() => ({lan:[{family:'IPv4', internal:false, address:'192.168.1.50'}]}),
    openDevice:options => openDevice({...options, home:w.homes.steward, fetch:(...args) => w.routed(...args)}),
    startServer:async hostConfig => {
      for (const item of [{circle:w.circle, dbPath, blobDir:join(w.homes.host,'v1','blobs')}, ...extras]) {
        const server=await startCoordinator({port:0, host:'127.0.0.1', v1:{dbPath:item.dbPath, blobDir:item.blobDir,
          origin:hostConfig.v1_origin, deviceKey:w.steward.deviceKey, lanMode:true}});
        servers.push(server);
        w.route.byCircle.set(item.circle,server.address().port);
        if (item.circle===w.circle) w.route.port=server.address().port;
      }
      writeJson(hostConfig.status_path,{status:'listening',protocol_version:1,pid:process.pid,port:hostConfig.port,public_url:hostConfig.v1_origin});
      return {stop};
    },
    waitReady:async hostConfig => readJson(hostConfig.status_path),
  };
  const start = extra => hostV1({home:w.homes.host},{...seams,...extra});
  const snapshot = () => [readJson(paths.config).v1_origin, w.steward.selectCircle(w.circle).origin,
    readJson(w.provisioningPath), readJson(join(w.homes.steward,'v1','circles',w.circle,'roster.json'))];
  return {dbPath,start,stop,snapshot,paths,seams,extras};
}

function durableRoster(path) {
  const db = new DatabaseSync(path, {readOnly:true});
  try {
    const config = JSON.parse(db.prepare("SELECT data FROM circle WHERE id='config'").get().data);
    const row = JSON.parse(db.prepare("SELECT data FROM rosters WHERE id=?").get(String(config.epoch)).data);
    return {config, ...row};
  } finally { db.close(); }
}

function stageCommittedRoster(path, envelope) {
  const db = new DatabaseSync(path);
  try {
    const config = JSON.parse(db.prepare("SELECT data FROM circle WHERE id='config'").get().data);
    db.prepare("UPDATE circle SET data=? WHERE id='config'").run(JSON.stringify({...config,epoch:envelope.payload.epoch}));
    db.prepare("INSERT INTO rosters(id,data) VALUES(?,?)").run(String(envelope.payload.epoch),
      JSON.stringify({signed:envelope,digest:p.digest(envelope.payload),bytes:p.canonicalize(envelope)}));
  } finally {db.close();}
}

function recordedLegacyProcess(host) {
  // Exercise the actual identity check with synthetic observations of an owned process, never a real signal.
  const pid = 41001;
  const config = readJson(host.paths.config);
  const entry = fileURLToPath(new URL('../bin/sparekin-coordinator', import.meta.url));
  const stat = ['S', ...Array.from({length:18}, ()=>'0'), '12345'].join(' ');
  writeJson(config.status_path,{status:'listening',protocol_version:1,pid,port:config.port,public_url:LEGACY});
  return {
    pid,
    identity: {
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
    },
  };
}

test('upgrading while an owned old listener is running stops it before writing or starting TLS', {timeout:60000}, async t => {
  const w=await legacyCircle(t),host=setupHost(w,t),old=recordedLegacyProcess(host),before=host.snapshot();
  let listening=true,stops=0,starts=0;
  const started=await host.start({...old.identity,portInUse:async()=>listening,processExists:()=>listening,
    stopServer:async (_config,status)=>{
      assert.equal(status.pid,old.pid);
      assert.deepEqual(host.snapshot(),before,'stop precedes local migration writes');
      assert.equal(durableRoster(host.dbPath).config.origin,LEGACY,'stop precedes coordinator commit');
      listening=false;
      stops++;
    },
    startServer:async (...args)=>{assert.equal(listening,false);starts++;return host.seams.startServer(...args);},
  });
  assert.equal(stops,1);assert.equal(starts,1);assert.equal(started.origin,HTTPS);
  assert.equal(durableRoster(host.dbPath).config.origin,HTTPS);
});

test('an owned old listener without a supported stop refuses before changing any state', {timeout:60000}, async t => {
  const w=await legacyCircle(t),host=setupHost(w,t),old=recordedLegacyProcess(host),before=host.snapshot();
  const store=durableRoster(host.dbPath);
  await assert.rejects(host.start({...old.identity,portInUse:async()=>true,processExists:()=>true}),
    /stop the existing LAN coordinator/i);
  assert.deepEqual(host.snapshot(),before);
  assert.deepEqual(durableRoster(host.dbPath),store);
});

test('an acknowledged-in-store publication can leave a local intent without blocking the upgrade', {timeout:60000}, async t => {
  const w=await legacyCircle(t),host=setupHost(w,t),extra=p.generateDeviceKeyPair();
  const members=[...w.e2.payload.members,{device_name:'retained member',joined_epoch:3,
    key_id:keyIdOf(extra.privateKey),public_key:p.exportPublicKey(extra.privateKey)}];
  const committed=legacySign({...w.e2.payload,epoch:3,members},w.rootKey);
  stageCommittedRoster(host.dbPath,committed);
  const intents=join(w.homes.steward,'v1','circles',w.circle,'intents.json');
  const unrelated={kind:'fixture'};
  writeJson(intents,{'roster-publication':{kind:'roster',token:randomUUID(),envelope:committed},unrelated});
  await host.start();
  const migrated=durableRoster(host.dbPath);
  assert.equal(migrated.config.epoch,4);
  await assertConverged(w,host.dbPath,migrated.signed,members);
  const saved=readJson(intents);
  assert.equal(Object.hasOwn(saved,'roster-publication'),false,'the committed intent is retired');
  assert.deepEqual(saved.unrelated,unrelated,'unrelated intents are not removed');
});

for (const [legacy,target,port] of [
  ['http://192.168.1.50','https://192.168.1.50:80',80],
  ['http://192.168.1.50:80','https://192.168.1.50:80',80],
  ['http://192.168.1.50:443','https://192.168.1.50',443],
  [LEGACY,HTTPS,8787],
]) {
  test('the LAN migration keeps effective port '+port+' for '+legacy, () => {
    assert.equal(lanHttpsOrigin(legacy),target);
    assert.equal(Number(new URL(target).port || '443'),port);
  });
}

async function assertConverged(w,dbPath,expected,members) {
  const digest=p.digest(expected.payload);
  const durable=durableRoster(dbPath),cached=await w.steward.rosterCache(w.circle).get();
  assert.equal(durable.config.epoch,expected.payload.epoch);
  assert.equal(durable.digest,digest);
  assert.equal(cached.highestAcceptedDigest,digest);
  assert.equal(w.steward.selectCircle(w.circle).rosterDigest,digest,'device metadata catches up');
  assert.deepEqual(durable.signed.payload.members,members);
  assert.deepEqual(cached.current.payload.members,members);
  const served=await w.member.refreshRoster(w.circle);
  assert.equal(p.digest(served.payload),digest);
  assert.deepEqual(served.payload.members,members);
}

for (const phase of ['device origin','roster cache','before bootstrap','after bootstrap']) {
  test('the durable commit survives interruption '+phase, {timeout:60000}, async t => {
    const w=await legacyCircle(t),host=setupHost(w,t);
    await assert.rejects(host.start({provision:async args=>{
      await provisionLocalCircle(args);
      throw new Error('simulated stop immediately after durable commit');
    }}),/simulated stop/);
    const {signed,digest}=durableRoster(host.dbPath);
    assert.equal(signed.payload.epoch,3);
    const statePath=join(w.homes.steward,'v1','state.json'),state=readJson(statePath);
    const owner=state.circles.find(x=>x.id===w.circle);owner.origin=HTTPS;
    if (phase==='before bootstrap'||phase==='after bootstrap') owner.rosterDigest=digest;
    writeJson(statePath,state);
    if (phase!=='device origin') {
      writeJson(join(w.homes.steward,'v1','circles',w.circle,'roster.json'),{current:signed,
        history:[...w.cache.history,w.cache.current],highestAcceptedEpoch:signed.payload.epoch,highestAcceptedDigest:digest});
    }
    if (phase==='after bootstrap') {
      const document=readJson(w.provisioningPath), issued=nowSeconds();
      const roster=p.signEnvelope('roster',{...document.roster.payload,coordinator:HTTPS,coordinator_key_id:w.steward.keyId,
        issued_at:iso(issued),valid_until:iso(issued+7*86400)},w.rootKey);
      writeJson(w.provisioningPath,{...document,origin:HTTPS,roster});
    }
    await host.start();
    assert.equal(host.snapshot()[0],HTTPS);
    assert.equal(readJson(w.provisioningPath).origin,HTTPS);
    await assertConverged(w,host.dbPath,signed,w.e2.payload.members);
  });
}

function addSecondCircle(w,host) {
  const circle=randomUUID(),rootKey=p.generateRootKeyPair().privateKey,rootFingerprint=keyIdOf(rootKey);
  const signed=(old)=>legacySign({...old.payload,circle,root_public_key:p.exportPublicKey(rootKey)},rootKey);
  const e1=signed(w.e1),e2=signed(w.e2);
  const cache={current:e2,history:[e1],highestAcceptedEpoch:2,highestAcceptedDigest:p.digest(e2.payload)};
  const provisioningPath=join(w.homes.steward,'v1','circles',circle,'provisioning.json');
  fs.writeFileSync(join(w.homes.steward,'v1','roots',circle+'.pem'),rootKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
  writeJson(provisioningPath,{circle_id:circle,origin:LEGACY,root_fingerprint:rootFingerprint,roster:e1,lan_mode:true});
  for (const [home,steward] of [[w.homes.steward,true],[w.homes.member,false]]) {
    const statePath=join(home,'v1','state.json'),state=readJson(statePath);
    const existing=state.circles.find(x=>x.id===w.circle);
    state.circles.push({...existing,id:circle,pinnedRootFingerprint:rootFingerprint,rosterDigest:cache.highestAcceptedDigest,
      ...(steward?{provisioningPath}:{})});
    writeJson(statePath,state);
    writeJson(join(home,'v1','circles',circle,'roster.json'),cache);
  }
  const dir=join(w.homes.host,'v1','circles',circle),dbPath=join(dir,'coordinator.sqlite');
  const second={...w,circle,rootKey,e1,e2,cache,rootFingerprint,provisioningPath};
  legacyStore(second,dbPath);
  const config=readJson(host.paths.config);writeJson(host.paths.config,{...config,circle_ids:[w.circle,circle]});
  host.extras.push({circle,dbPath,blobDir:join(dir,'blobs')});
  return {second,dbPath};
}

test('two hosted circles resume after only the first coordinator commit', {timeout:60000}, async t => {
  const w=await legacyCircle(t),host=setupHost(w,t),{second,dbPath}=addSecondCircle(w,host);
  await assert.rejects(host.start({provision:async args=>{
    assert.equal(args.circle.id,w.circle);
    await provisionLocalCircle(args);
    throw new Error('simulated stop after the first circle commit');
  }}),/simulated stop/);
  const a=durableRoster(host.dbPath),b=durableRoster(dbPath);
  assert.equal(a.config.epoch,3);assert.equal(a.config.origin,HTTPS);
  assert.equal(b.config.epoch,2);assert.equal(b.config.origin,LEGACY);
  assert.equal(host.snapshot()[0],LEGACY);
  await host.start();
  const migratedB=durableRoster(dbPath);
  assert.equal(migratedB.config.epoch,3);
  await assertConverged(w,host.dbPath,a.signed,w.e2.payload.members);
  await assertConverged(second,dbPath,migratedB.signed,second.e2.payload.members);
});
