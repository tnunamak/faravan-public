import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dockerFacts,dockerStoppedRow} from '../lib/v1/docker-state.mjs';
test('a definite virtualization failure is shown even when the daemon check timed out', () => {
  const daemon = {name:'sbx_daemon', ok:false, unknown:true};
  const kvm = {name:'kvm_access', ok:false, label:'Virtualization is unavailable.'};
  assert.equal(dockerFacts([daemon,kvm]).running, false);
  assert.equal(dockerStoppedRow([daemon,kvm]).cause, 'kvm_access');
  assert.equal(dockerStoppedRow([daemon]).cause, 'sbx_daemon');
});
