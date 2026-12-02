// A private (tailnet) circle host that the app stops and starts again must come back without asking the lender again.
// A graceful stop used to retire the durable route, so the automatic start found no approved route and ended in
// consent_required ("Gozar could not publish this coordinator"). A private durable route is now suspended instead
// (approval kept, forwarding withdrawn); a public route is still retired (see gozar-hosting.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {userInfo} from 'node:os';
import {join} from 'node:path';
import {createHosting, publishedOrigin} from '../lib/coordinator-hosting.mjs';
import {stagedExposure} from './helpers/gozar-fixture.mjs';
import {startChatgptGateway} from '../lib/v1/chatgpt-mcp.mjs';
import './helpers/no-browser.mjs';

for (const reach of ['tailnet','lan','internet']) {
  test('stopping and restarting a durable '+reach+' coordinator host '+(reach!=='internet'?'resumes without new consent':'retires the route'), {timeout:30000}, async t=>{
    const fixture=await stagedExposure(t,{kind:'durable',reach});
    const directory=await mkdtemp(join(userInfo().homedir,'.tmp','fr-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    const app=await startChatgptGateway({home:directory,localOrigin:()=> 'http://127.0.0.1:1'});
    t.after(()=>app.close());
    const exposure=createHosting({directory,owner:'private-resume',api:fixture.gozar});
    t.after(()=>exposure.close().catch(()=>{}));
    const target='127.0.0.1:'+app.port, spec={target,reach,usage:'durable'};
    const [offer]=await exposure.offers(spec);
    await exposure.select(spec,offer);
    const route=await exposure.start(offer.approval);
    assert.ok(publishedOrigin(route,target),'control: the route was published after consent');
    await exposure.shutdown({origin:route.published});
    if(reach!=='internet'){
      const paused=await exposure.status();
      assert.equal(paused.state,'suspended','shutdown paused the route');
      assert.equal(paused.published,null,'a paused route forwards nothing');
      assert.equal(exposure.read().handle?.id,route.handle.id,'the approved durable route is kept');
      const resumed=await exposure.start(undefined,{explicit:false});
      assert.ok(publishedOrigin(resumed,target),'automatic start republishes without approval');
    } else {
      await assert.rejects(exposure.start(undefined,{explicit:false}),{code:'consent_required'});
    }
  });
}
