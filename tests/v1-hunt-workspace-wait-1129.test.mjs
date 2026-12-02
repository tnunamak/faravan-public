import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {agentDisplayName} from '../lib/v1/lending-wait.mjs';
test('display names are always strings even for an unmapped name',()=>{
  assert.equal(agentDisplayName('codex'),'ChatGPT (Codex)');
  assert.equal(agentDisplayName('Custom Agent'),'Custom Agent');
  assert.equal(agentDisplayName('toString'),'toString');
});
