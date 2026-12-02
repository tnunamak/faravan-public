import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {once} from 'node:events';
import * as p from '../lib/protocol/index.mjs';
import {deviceCertificate} from '../lib/tls-cert.mjs';
import {createClient} from '../lib/v1/client.mjs';

const circle='00000000-0000-4000-8000-000000000001';
const id=key=>p.fingerprint(p.exportPublicKey(key));
test('join refuses a wrong TLS device before transmitting the invite',async t=>{
  const root=p.generateRootKeyPair().privateKey,host=p.generateDeviceKeyPair().privateKey;
  const wrong=p.generateDeviceKeyPair().privateKey,borrower=p.generateDeviceKeyPair().privateKey;
  let requests=0,plaintextBytes=0;
  const server=https.createServer({key:wrong.export({type:'pkcs8',format:'pem'}),cert:deviceCertificate(wrong)},(req,res)=>{requests++;res.end();});
  server.on('secureConnection',socket=>socket.on('data',bytes=>plaintextBytes+=bytes.length));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='https://127.0.0.1:'+server.address().port,seed=Buffer.alloc(32,23);
  const invite=p.createInvite({circle,coordinator:origin,invite_id:circle,invite_public_key:p.exportPublicKey(p.privateKeyFromSeed(seed)),created_at:'2026-11-29T00:00:00Z',expires_at:'2026-11-30T00:00:00Z',lan_mode:true},root);
  const link=p.encodeInviteLink(invite,seed,id(host));
  const client=createClient({origin,circle,deviceKey:borrower,lanMode:true,pinnedRootFingerprint:id(root),clock:()=>Date.parse('2026-11-29T12:00:00Z')/1000,rosterCache:{get:async()=>null,set:async()=>{}},retry:{maxAttempts:1}});
  await assert.rejects(client.enroll(link),error=>error.cause?.code==='tls_pin_mismatch');
  assert.equal(requests,0);assert.equal(plaintextBytes,0);
  assert.equal(p.decodeInviteLink(link).coordinator_key_id,id(host));
});

test('signed coordinator key permits a handover and refuses any other device',async t=>{
  const root=p.generateRootKeyPair().privateKey,first=p.generateDeviceKeyPair().privateKey,next=p.generateDeviceKeyPair().privateKey;
  let requests=0,roster;
  const server=https.createServer({key:next.export({type:'pkcs8',format:'pem'}),cert:deviceCertificate(next)},(req,res)=>{requests++;res.setHeader('content-type','application/json');res.end(p.canonicalize(roster));});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
  const origin='https://127.0.0.1:'+server.address().port;
  const make=key=>p.createRoster({circle,epoch:1,issued_at:new Date().toISOString().replace(/\.\d{3}Z$/,'Z'),coordinator:origin,coordinator_key_id:id(key),lan_mode:true,members:[first,next].map(k=>({key_id:id(k),public_key:p.exportPublicKey(k),joined_epoch:1}))},root);
  const clientFor=key=>{roster=make(key);return createClient({origin,circle,deviceKey:first,lanMode:true,pinnedRootFingerprint:id(root),rosterCache:{get:async()=>({current:roster,history:[]}),set:async()=>{}},retry:{maxAttempts:1}});};
  // A changed certificate may serve only the roster read; this roster still names
  // the first device, so it cannot authorize the device actually serving it.
  await assert.rejects(clientFor(first).refreshRoster());assert.equal(requests,1);
  await clientFor(next).refreshRoster();assert.equal(requests,2);
});

test('short publication lookup pins the host and preserves the pin in the resolved private fragment',async t=>{
  const {resolveShortLink}=await import('../lib/v1/short-invite.mjs');
  const {createCircleTransport}=await import('../lib/v1/circle-transport.mjs');
  const transport=createCircleTransport();t.after(()=>transport.close());
  const root=p.generateRootKeyPair().privateKey,host=p.generateDeviceKeyPair().privateKey;
  let publication;const paths=[];
  const server=https.createServer({key:host.export({type:'pkcs8',format:'pem'}),cert:deviceCertificate(host)},(req,res)=>{
    paths.push(req.url);res.setHeader('content-type','application/json');res.end(p.canonicalize(publication));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
  const origin='https://127.0.0.1:'+server.address().port,seed=Buffer.alloc(32,42),inviteKey=p.privateKeyFromSeed(seed);
  const invite=p.createInvite({circle,coordinator:origin,invite_id:circle,invite_public_key:p.exportPublicKey(inviteKey),created_at:'2026-11-29T00:00:00Z',expires_at:'2026-11-30T00:00:00Z',lan_mode:true},root);
  publication={envelope:invite,invite_binding:p.createInviteBinding(invite,inviteKey)};
  const link=p.encodeShortLink({coordinator:origin,code:'abcde23456',seed,coordinator_key_id:id(host)});
  assert.equal(p.decodeInviteLink(await resolveShortLink(link,{fetch:transport.fetch})).coordinator_key_id,id(host));
  assert.deepEqual(paths,['/v1/invites/abcde23456']);
  const wrong=p.encodeShortLink({coordinator:origin,code:'abcde23456',seed,coordinator_key_id:id(root)});
  await assert.rejects(resolveShortLink(wrong),error=>error.cause?.code==='tls_pin_mismatch');
  assert.equal(paths.length,1);
});

for(const managed of [true,false])test((managed?'managed':'raw')+' LAN coordinator presents the hosting device key', {timeout:15000},async t=>{
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
  const {spawn}=await import('node:child_process');
  const {openDevice}=await import('../lib/v1/device.mjs');
  const {pinnedFetch}=await import('../lib/circle-tls.mjs');
  const home=await fs.mkdtemp(path.join(os.homedir(),'.tmp/circle-tls-managed-'));
  const appHome=path.join(home,'app'),hostHome=path.join(home,'host');await fs.mkdir(hostHome);
  const device=await openDevice({home:appHome,ensureDefault:false,origin:null});
  const config=path.join(hostHome,'host.json');
  const address=Object.values(os.networkInterfaces()).flat().find(a=>a.family==='IPv4'&&!a.internal)?.address;
  assert(address,'requires a non-loopback interface');
  const origin='https://'+address+':49999';
  await fs.writeFile(config,JSON.stringify({schema_version:1,protocol_version:1,port:0,v1_origin:origin,data_dir:path.join(hostHome,'tasks'),reachability:{kind:'lan',publicUrl:origin}}));
  const child=spawn(process.execPath,[new URL('../bin/sparekin-coordinator',import.meta.url).pathname,...(managed?['--host-config',config]:[])],{env:{PATH:process.env.PATH,HOME:home,FARAVAN_HOME:appHome,FARAVAN_COORDINATOR_HOME:hostHome,...(!managed?{FARAVAN_COORDINATOR_HOST:address,FARAVAN_COORDINATOR_PORT:'0',FARAVAN_COORDINATOR_V1_ORIGIN:origin}:{})},stdio:['ignore','pipe','pipe']});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){const exit=once(child,'exit');child.kill('SIGTERM');await exit;}await fs.rm(home,{recursive:true,force:true});});
  let stderr='';child.stderr.on('data',bytes=>stderr+=bytes);
  const status=await new Promise((resolve,reject)=>{
    let text='';child.stdout.on('data',bytes=>{text+=bytes;if(text.includes('\n'))resolve(JSON.parse(text.split('\n')[0]));});
    child.once('exit',()=>reject(new Error(stderr)));
  });
  const response=await pinnedFetch('https://'+address+':'+status.port+'/v1/circles/'+circle+'/roster',{}, {key:device.deviceKey,pin:device.keyId});
  assert.equal(response.status,404);await response.body.cancel();
});
