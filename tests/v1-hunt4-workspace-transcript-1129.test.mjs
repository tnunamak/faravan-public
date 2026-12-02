import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {workspaceTranscript} from '../lib/v1/workspace-transcript.mjs';
test('the transcript retains valid token counts without rendering invalid ones as measurements',()=>{
  const transcript=workspaceTranscript('/workspace/test');
  const input=JSON.stringify({type:'turn.completed',usage:{input_tokens:0,output_tokens:123,cached_input_tokens:-1,cache_read_input_tokens:1.5}});
  const result=JSON.parse(transcript.append('stdout',input+'\n'));
  assert.deepEqual(result,{type:'turn.completed',usage:{input_tokens:0,output_tokens:123}});
});
