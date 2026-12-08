import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { appFixture, api, boundedFetch } from './helpers/v1-app-fixture.mjs';

async function browserHeaders(app) {
  const result = await boundedFetch(app.handoffUrl(), {redirect: 'manual'});
  await result.text();
  return {cookie: result.headers.get('set-cookie').split(';')[0], origin: new URL(app.origin).origin};
}
import { call, cookieOf } from './helpers/phone-client.mjs';
import { funnelPortsFromSelf } from '../lib/v1/phone-access.mjs';

function fakeTailscale(entries = [], {allowed = [8443,10000,443], refuse = false} = {}) {
  const routes = new Map(entries), calls = [];
  return {routes, calls, tailscale: {
    self: async () => ({dnsName: 'synthetic.tail1234.ts.net', addresses: []}),
    served: async port => routes.get(port) ?? null, funnelPorts: async () => allowed,
    async funnel(port, target) { if (refuse) throw new Error('synthetic refusal'); calls.push(['funnel', port, target]); routes.set(port, target); },
    async unfunnel(port) { calls.push(['unfunnel', port]); routes.delete(port); },
  }};
}

test('Funnel capabilities use supported ports in Faravan order', () => {
  assert.deepEqual(funnelPortsFromSelf({}), [8443,10000,443]);
  assert.deepEqual(funnelPortsFromSelf({CapMap:{'https://tailscale.com/cap/funnel-ports?ports=443,8000-9000':[]}}), [8443,443]);
  assert.deepEqual(funnelPortsFromSelf({CapMap:{'https://tailscale.com/cap/funnel-ports?ports=81':[]}}), []);
});

test('public HTTPS is local opt-in and a full device pairs using only the local confirmation', {timeout: 120000}, async t => {
  const {tailscale, routes, calls} = fakeTailscale();
  const f = await appFixture(t);
  const {app} = await f.start('public-phone', {tailscale});
  const settings = '/api/phone/settings';
  const enable = {enabled: true, publicRoute: true};
  assert.equal((await api(app, settings, {method:'POST', body:enable, status:403})).code, 'local_session_required');
  assert.deepEqual(calls, []);
  const here = await browserHeaders(app);
  const on = await api(app, settings, {method:'POST', body:enable, headers:here, token:null});
  assert.equal(on.publicRoute, true);
  assert.equal(on.reach.state, 'public');
  assert.equal(on.reach.headline, 'Reachable from the internet');
  assert.equal(on.origin, 'https://synthetic.tail1234.ts.net:8443');
  assert.ok(on.reach.facts.join(' ').includes(on.origin));
  assert.equal(on.fullAvailable, true);
  const target = routes.get(8443);
  assert.match(target, /^http:\/\/127\.0\.0\.1:\d+$/);
  const phone = (path, options={}) => call(target, path, {...options, host:new URL(on.origin).host,
    originHeader:options.method==='POST'?on.origin:undefined});
  assert.equal((await phone('/pair')).status, 200);
  assert.equal((await phone('/api/status')).status, 404, 'public link is not full app access');
  const started = await api(app, '/api/phone/pairing', {method:'POST',body:{access:'full'}});
  const claim = await phone('/phone/api/pair/claim',{method:'POST',body:{code:started.pairing.code,label:'Synthetic phone'}});
  assert.equal(claim.status,200,claim.text);
  assert.equal(claim.json.phrase.length,3);
  assert.match(claim.headers['set-cookie'].join(';'), /Secure/);
  const confirm = {id:started.pairing.id,confirmed:true};
  assert.equal((await api(app, '/api/phone/pairing/confirm',{method:'POST',body:confirm,status:403})).code, 'confirm_on_this_computer');
  await api(app, '/api/phone/pairing/confirm',{method:'POST',body:confirm,headers:here,token:null});
  const paired = await phone('/phone/api/pair/status',{cookie:cookieOf(claim)});
  assert.equal(paired.json.state,'paired');
  assert.equal(paired.json.full,true);
  assert.equal((await phone('/api/status',{cookie:cookieOf(paired)})).status,200);
  await api(app, settings,{method:'POST',body:{enabled:false}});
  assert.deepEqual(calls.at(-1),['unfunnel',8443]);
  assert.equal(routes.size,0);
});

test('Funnel skips foreign entries and refuses unsupported or denied public activation', {timeout:120000}, async t => {
  const f = await appFixture(t);
  const foreign = 'http://127.0.0.1:1111';
  for (const [name, options] of [['foreign',{}],['unsupported',{allowed:[]}],['denied',{refuse:true}]]) {
    const {tailscale,routes,calls} = fakeTailscale([[8443,foreign]],options);
    const {app} = await f.start('public-'+name,{tailscale});
    const on = await api(app,'/api/phone/settings',{method:'POST',body:{enabled:true,publicRoute:true},
      headers:await browserHeaders(app),token:null});
    assert.equal(on.reach.state,name==='foreign'?'public':'problem');
    assert.equal(on.origin,name==='foreign'?'https://synthetic.tail1234.ts.net:10000':null);
    assert.equal(routes.get(8443),foreign);
    await api(app,'/api/phone/settings',{method:'POST',body:{enabled:false}});
    assert.deepEqual(calls.filter(call=>call[0]==='unfunnel'),name==='foreign'?[['unfunnel',10000]]:[]);
  }
});
