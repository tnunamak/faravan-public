import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createEventReplay} from '../lib/v1/event-stream.mjs';
test('the same job update is replayed after a producer reuses its event object',()=>{
  const replay=createEventReplay();
  const event={id:1,type:'lending',data:{status:'running'}};
  const original=replay.append(event);
  event.id=2;event.data.status='finished';
  replay.append(event);
  assert.deepEqual(replay.framesAfter(1).length,1);
  assert.equal(replay.since(0)[0].data.status,'running');
  const [copy]=replay.since(0);
  copy.data.status='changed';
  assert.equal(replay.since(0)[0].data.status,'running');
  assert.equal(replay.framesAfter(0)[0],original);
});
