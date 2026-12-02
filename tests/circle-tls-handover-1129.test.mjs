import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {once} from 'node:events';
import * as p from '../lib/protocol/index.mjs';
import {deviceCertificate} from '../lib/tls-cert.mjs';
import {createClient} from '../lib/v1/client.mjs';
import {createCircleTransport} from '../lib/v1/circle-transport.mjs';

const circle='00000000-0000-4000-8000-000000000001';
const id=key=>p.fingerprint(p.exportPublicKey(key));
for(const pooled of [false,true])for(const scenario of ['handover','wrong coordinator','wrong root','stale roster']) {
  test(`${pooled?'app':'default'} transport: cached TLS pin ${scenario}`,async t=>{
    const root=p.generateRootKeyPair().privateKey,first=p.generateDeviceKeyPair().privateKey;
    const next=p.generateDeviceKeyPair().privateKey,member=p.generateDeviceKeyPair().privateKey;
    const paths=[];let served;
    const server=https.createServer({key:next.export({type:'pkcs8',format:'pem'}),cert:deviceCertificate(next)},(req,res)=>{
      paths.push([req.method,req.url]);res.setHeader('content-type','application/json');res.end(p.canonicalize(served));
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const origin='https://127.0.0.1:'+server.address().port;
    const make=(epoch,key,signer=root)=>p.createRoster({circle,epoch,issued_at:new Date().toISOString().replace(/\.\d{3}Z$/,'Z'),
      coordinator:origin,coordinator_key_id:id(key),lan_mode:true,
      members:[first,next,member].map(k=>({key_id:id(k),public_key:p.exportPublicKey(k),joined_epoch:1}))},signer);
    const cached=make(2,first);let saved={current:cached,history:[]};
    served=scenario==='wrong coordinator'?make(3,first):scenario==='wrong root'?make(3,next,p.generateRootKeyPair().privateKey):make(scenario==='stale roster'?1:3,next);
    const transport=pooled?createCircleTransport():null;t.after(()=>transport?.close());
    const client=createClient({origin,circle,deviceKey:member,lanMode:true,pinnedRootFingerprint:id(root),
      ...(transport?{fetch:transport.fetch}:{}),rosterCache:{get:async()=>saved,set:async value=>{saved=value;}},retry:{maxAttempts:1}});
    // Ordinary reads and writes must fail during TLS, before any HTTP is transmitted.
    await assert.rejects(client.listMemberOrigins());
    await assert.rejects(client.proposeMemberOrigin({}));
    assert.deepEqual(paths,[]);
    if(scenario==='handover') {
      await client.refreshRoster();assert.equal(saved.current.payload.coordinator_key_id,id(next));
      assert.equal(saved.current.payload.epoch,3);
      assert.deepEqual(paths.map(([method,url])=>[method,url.split('/').at(-1)]),[['GET','roster'],['GET','roster']]);
      served={items:[]};assert.deepEqual(await client.listMemberOrigins(),[]);
      assert.equal(paths.at(-1)[1],`/v1/circles/${circle}/member-origins`);
    } else {
      await assert.rejects(client.refreshRoster());
      assert.deepEqual(saved.current,cached);
      assert.deepEqual(paths,[['GET',`/v1/circles/${circle}/roster`]]);
      const count=paths.length;
      await assert.rejects(client.listMemberOrigins());await assert.rejects(client.proposeMemberOrigin({}));
      assert.equal(paths.length,count);
    }
  });
}
