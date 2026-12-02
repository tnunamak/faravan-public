import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lendingBlockers} from '../lib/v1/blockers.mjs';
test('one pending Docker check cannot hide a definite prerequisite from the agent row',()=>{
  const model=lendingBlockers({docker:{installed:null,running:true,signedIn:true},intent:{on:true},
    readinessRequirements:[{cause:'host_disk_low',label:'Free up disk space before lending.'}],
    agents:[{id:'claude-code-subscription',enabled:true,installed:true,signedIn:true}]});
  assert.equal(model.first?.cause,'host_disk_low');
  const agent=model.items.find(x=>x.key==='agent');
  assert.equal(agent.status,'waits');
  assert.equal(agent.waits_for,'readiness_requirement');
});
