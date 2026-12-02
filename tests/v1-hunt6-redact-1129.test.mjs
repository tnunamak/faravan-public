import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createTranscriptBuffer} from '../lib/v1/transcript.mjs';

test('a UTF-8 character can span provider chunks without changing the transcript', () => {
  const transcript=createTranscriptBuffer();
  const line=Buffer.from('Done: café 🐈\n');
  const split=line.indexOf(Buffer.from('🐈'))+2;
  assert.equal(transcript.append(line.subarray(0,split)), '');
  assert.equal(transcript.append(line.subarray(split)), 'Done: café 🐈\n');
  assert.deepEqual(transcript.snapshot(), {text:'Done: café 🐈\n',truncated:false});
});
