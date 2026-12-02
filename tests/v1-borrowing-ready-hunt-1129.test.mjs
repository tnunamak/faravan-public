import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createOfferReader} from '../lib/v1/offers.mjs';

test('an interrupted offer read does not acknowledge offers it never returned', async () => {
  const sinceSeen = [];
  const offer = {job_digest: 'example-job'};
  const reader = createOfferReader({client: {
    async capabilities() { return {capabilities: ['offers_v1']}; },
    async *listOffers({since, onRevision}) {
      sinceSeen.push(since);
      if (sinceSeen.length === 1) {
        onRevision('snapshot-1');
        yield offer;
        throw new Error('interrupted reading offers');
      }
      if (since === undefined) {
        onRevision('snapshot-1');
        yield offer;
      }
    },
  }});
  await assert.rejects(reader.read(), /interrupted reading offers/);
  assert.deepEqual((await reader.read()).items, [offer]);
  await reader.read();
  assert.deepEqual(sinceSeen, [undefined, undefined, 'snapshot-1']);
});
