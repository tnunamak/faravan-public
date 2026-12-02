import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHeartbeat} from '../lib/v1/heartbeat.mjs';
import {waitingSummary} from '../lib/v1/status-contract.mjs';

test('a known Docker sign-in blocker checks in without discovering agent accounts', async () => {
  const now=Date.parse('2026-11-29T00:00:00Z'),device='fixture-device',report=[];
  const beat=createHeartbeat({
    boot:'fixture-boot',
    snapshot:async()=>{throw new Error('agent account evidence is unavailable');},
    knownBlockedSnapshot:()=>({intent:{state:'blocked',reason:'docker_signed_out',until:null},execution:{state:'idle'},agents:[]}),
    send:async body=>report.push({device,deviceName:'lender-laptop',online:true,source:'heartbeat',last_heartbeat_at:new Date(now).toISOString(),...body}),
  });
  await beat.beat();
  assert.equal(report.length,1,'the fake host receives a signed-out, not-ready check-in');
  const answer=waitingSummary({devices:report},{now});
  assert.match(answer,/lender-laptop is online but isn't lending \(needs Docker sign-in\)/);
  assert.doesNotMatch(answer,/hasn't checked in/);
  const late=waitingSummary({devices:report},{now:now+90000});
  assert.match(late,/lender-laptop hasn't checked in/);
  const offline=waitingSummary({devices:[{...report[0],online:false}]},{now});
  assert.match(offline,/lender-laptop hasn't checked in/);
});
