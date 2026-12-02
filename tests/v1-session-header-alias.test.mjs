import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {requestToken} from '../lib/v1/loopback-security.mjs';

test('Faravan session header is primary and the existing Sparekin header remains accepted', () => {
  assert.equal(requestToken({headers:{'x-faravan-session-token':'new'}}), 'new');
  assert.equal(requestToken({headers:{'x-sparekin-session-token':'old'}}), 'old');
  assert.equal(requestToken({headers:{'x-faravan-session-token':'new','x-sparekin-session-token':'old'}}), 'new');
});
test('a session token in the query string is never a credential', () => {
  assert.equal(requestToken({headers:{}}), null);
  assert.equal(requestToken({headers:{'x-sparekin-session-token':''}}), null);
});

async function legacyDaemon(t) {
  const {createServer} = await import('node:http');
  const {mkdtemp,mkdir,writeFile,rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const home = await mkdtemp(join(tmpdir(),'legacy-daemon-'));
  const token = 'synthetic-transition-token';
  const server = createServer((req,res) => {
    const allowed = req.headers['x-sparekin-session-token'] === token;
    res.writeHead(allowed?200:401,{'content-type':'application/json'});
    res.end(JSON.stringify(!allowed?{code:'unauthorized'}:req.url==='/api/handoff'?{url:'http://127.0.0.1:'+server.address().port+'/auth/handoff?code=legacy-once'}:{enabled:false,intent:'off'}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(home,{recursive:true,force:true});});
  await mkdir(join(home,'v1'));
  await writeFile(join(home,'v1/app.json'),JSON.stringify({pid:process.pid,port:server.address().port,token}));
  return {home,token,origin:'http://127.0.0.1:'+server.address().port};
}
test('new status client reads a legacy-only daemon and rejects tokenless callers', async t => {
  const d = await legacyDaemon(t);
  const {readLending} = await import('../lib/v1/status.mjs');
  assert.deepEqual(await readLending(d.home),{enabled:false,intent:'off'});
  const rejected=await fetch(d.origin+'/api/lending');
  assert.equal(rejected.status,401);await rejected.arrayBuffer();
});
test('new UI API reads a legacy-only daemon with unchanged token secrecy', async t => {
  const d = await legacyDaemon(t);
  const {createApi} = await import('../ui/v1/src/api.mjs');
  let sentHeaders;
  const api=createApi(d.token,async(url,options)=>{
    assert.ok(!url.includes(d.token));
    assert.equal(options.referrerPolicy,'no-referrer');
    sentHeaders = options.headers;
    return fetch(d.origin+url,options);
  });
  assert.deepEqual(await api.get('lending'),{enabled:false,intent:'off'});
  assert.equal(sentHeaders['x-faravan-session-token'],sentHeaders['x-sparekin-session-token']);
});
test('new CLI discovery reuses a live legacy-only daemon', async t => {
  const d = await legacyDaemon(t);
  const {execFile} = await import('node:child_process');
  const {promisify} = await import('node:util');
  const {fileURLToPath} = await import('node:url');
  const run=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../bin/sparekin',import.meta.url)),'app'],
    {env:{...process.env,SPAREKIN_HOME:d.home,FARAVAN_HOME:d.home,SPAREKIN_NO_BROWSER:'1',FARAVAN_NO_BROWSER:'1'},timeout:10000})
    .then(r=>({code:0,...r}),e=>({code:e.code,stdout:e.stdout??'',stderr:e.stderr??''}));
  assert.equal(run.code,0,'CLI must reuse legacy listener');
  assert.ok(!(run.stdout+run.stderr).includes(d.token),'no token in CLI output');
});

async function additionalLegacyListener(t) {
  const {createServer}=await import('node:http');
  const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const home=await mkdtemp(join(tmpdir(),'additional-legacy-')), token='synthetic-additional-token', seen=[];
  let origin;
  const server=createServer((req,res)=>{
    seen.push({path:req.url,method:req.method,headers:req.headers});
    const allowed=req.headers['x-sparekin-session-token']===token;
    const absent=req.url.startsWith('/api/ops');
    res.writeHead(!allowed?401:absent?404:200,{'content-type':'application/json'});
    res.end(JSON.stringify(!allowed?{code:'unauthorized'}:absent?{code:'not_found'}:
      req.url==='/api/handoff'?{url:origin+'/auth/handoff?code=synthetic-once'}:
      req.url==='/api/circles'?[]:{enabled:false}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(home,{recursive:true,force:true});});
  await mkdir(join(home,'v1'));
  await writeFile(join(home,'v1/app.json'),JSON.stringify({pid:process.pid,port:server.address().port,token}));
  return {home,origin,token,seen};
}
function assertAdditionalHeaders(d) {
  assert.ok(d.seen.length);
  for(const request of d.seen){
    assert.equal(request.headers['x-faravan-session-token'],d.token);
    assert.equal(request.headers['x-sparekin-session-token'],d.token);
    assert.ok(!request.path.includes(d.token));
  }
}
test('additional Mac discovery authenticates against legacy-only listener',async t=>{
  const d=await additionalLegacyListener(t);
  const {discoverRunningApp}=await import('../lib/v1/macos-launch.mjs');
  assert.ok(await discoverRunningApp(d.home));assertAdditionalHeaders(d);
});
test('additional Mac handoff uses legacy listener without exposing session URL',async t=>{
  const d=await additionalLegacyListener(t);
  const {handoffFor}=await import('../lib/v1/macos-launch.mjs');
  assert.equal(await handoffFor(d),d.origin+'/auth/handoff?code=synthetic-once');
  assertAdditionalHeaders(d);
});
test('additional setup handoff succeeds against legacy-only listener',async t=>{
  const d=await additionalLegacyListener(t),opened=[];
  const {runOpenSetup}=await import('../lib/v1/open-setup.mjs');
  const {requestHandoffLink}=await import('../lib/v1/handoff-link.mjs');
  assert.equal(await runOpenSetup([],{ensureHandoff:()=>requestHandoffLink(d),
    openUrl:url=>opened.push(url),stdout:{write(){}},stderr:{write(){}}}),0);
  assert.deepEqual(opened,[d.origin+'/auth/handoff?code=synthetic-once#/setup']);
  assert.ok(!opened[0].includes(d.token));assertAdditionalHeaders(d);
});
test('additional operation client preserves legacy REST fallback authentication',async t=>{
  const d=await additionalLegacyListener(t);
  const {createOpsClient}=await import('../lib/v1/ops/execute.mjs');
  assert.deepEqual(await createOpsClient({home:d.home,autostart:false}).call('lending.get'),{enabled:false});
  assert.deepEqual(d.seen.map(x=>x.path),['/api/ops/lending.get','/api/ops','/api/lending']);
  assertAdditionalHeaders(d);
});
test('additional uninstall planning reads legacy circles without any mutation',async t=>{
  const d=await additionalLegacyListener(t);
  const {uninstallPlan}=await import('../lib/v1/uninstall.mjs');
  const plan=await uninstallPlan({home:d.home,userHome:d.home,installDir:d.home,platform:'linux',keepData:true,
    env:{XDG_CONFIG_HOME:d.home,XDG_DATA_HOME:d.home}});
  assert.equal(plan.dry_run,true);assert.deepEqual(plan.circles,[]);
  assert.deepEqual(d.seen.map(x=>[x.method,x.path]),[['GET','/api/circles']]);assertAdditionalHeaders(d);
});
// The UI signs in with the HttpOnly handoff cookie, so its bootstrap sends no session header under either name.
test('the bootstrap sends no session token header under either alias',async()=>{
  const {bootstrap}=await import('../ui/v1/src/bootstrap.mjs');
  assert.ok(!bootstrap.toString().includes('x-faravan-session-token'));
  assert.ok(!bootstrap.toString().includes('x-sparekin-session-token'));
});
