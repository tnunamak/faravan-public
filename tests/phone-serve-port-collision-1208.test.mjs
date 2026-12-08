import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { appFixture, api, boundedFetch } from './helpers/v1-app-fixture.mjs';

async function browserHeaders(app) {
  const result = await boundedFetch(app.handoffUrl(), {redirect: 'manual'});
  await result.text();
  return {cookie: result.headers.get('set-cookie').split(';')[0], origin: new URL(app.origin).origin};
}
test('private HTTPS chooses and persists a free alternate port without replacing another route', {timeout:120000}, async t => {
  const foreign = 'http://127.0.0.1:1234', routes = new Map([[9443,foreign]]), calls=[];
  const tailscale={
    self: async()=>({dnsName:'synthetic.tail1234.ts.net',addresses:[]}),
    served:async port=>routes.get(port)??null,
    async serve(port,target){calls.push(['serve',port]);routes.set(port,target);},
    async unserve(port){calls.push(['unserve',port]);routes.delete(port);},
  };
  const f=await appFixture(t);
  const {app}=await f.start('private-collision',{tailscale});
  const here=await browserHeaders(app);
  const change=enabled=>api(app,'/api/phone/settings',{method:'POST',body:{enabled,tailscaleHttps:true},headers:here,token:null});
  assert.equal((await change(true)).origin,'https://synthetic.tail1234.ts.net:9444');
  assert.equal(routes.get(9443),foreign);
  await change(false);
  assert.equal(routes.get(9443),foreign);
  routes.delete(9443);
  assert.equal((await change(true)).origin,'https://synthetic.tail1234.ts.net:9444');
  await change(false);
  assert.deepEqual(calls,[['serve',9444],['unserve',9444],['serve',9444],['unserve',9444]]);
});
