import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createOfferBook} from '../lib/v1/offer-book.mjs';
const view={job_digest:'one-offer',job:{payload:{circle:'friends',expires_at:new Date(2000).toISOString(),requirements:{harness:['codex'],limits:{wall_seconds:30}}}}};
const offered=[{view,reason:'none',mode:'ask'}];
test('an old poll finishing late cannot hide a newer absence',()=>{
  let now=400; const offers=createOfferBook({now:()=>now}), root={};
  assert.deepEqual(offers.sight(root,{account:'one',readAt:200,listed:offered}).decisions,[]);
  now=450;
  const result=offers.sight(root,{account:'two',readAt:300,listed:[]});
  assert.deepEqual(result.decisions.map(row=>row.outcome),['taken_by_other']);
});
test('a delayed old reply cannot erase a genuinely newer sighting',()=>{
  let now=400;const offers=createOfferBook({now:()=>now}),root={};
  offers.sight(root,{account:'one',readAt:320,listed:offered});
  now=450;
  offers.sight(root,{account:'two',readAt:200,listed:offered});
  now=500;
  assert.deepEqual(offers.sight(root,{account:'three',readAt:280,listed:[]}).decisions,[]);
});
