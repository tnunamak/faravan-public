import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {jobsListVM, needsYouCount, needsYouItems} from '../ui/v1/src/view-models.mjs';

const circle = {id:'circle-a'};
const own = {id:'own-approval', jobDigest:'sha256:own', ownJob:true, requesterName:'Me', job:{circle:circle.id}};
const incoming = {id:'incoming-approval', jobDigest:'sha256:incoming', ownJob:false, requesterName:'Morgan', job:{circle:circle.id}};
const listed = card => ({kind:'approval', approvalId:card.id, job_digest:card.jobDigest, circle});
function compare(approvals, attention, expected) {
  // Current Jobs binds review links to real rows by circle and digest. The
  // own card can be authoritative before borrower-side history is loaded.
  const jobs = approvals.map(card => ({job_digest:card.jobDigest, role:'received', status:'Waiting', circle}));
  const args = {approvals, jobs, home:{attention}};
  const vm = jobsListVM(jobs, {jobApprovals:approvals, now:Date.UTC(2026,0,1), computerZone:'UTC'});
  const links = vm.groups.flatMap(group => group.rows.flatMap(row => row.attention?.href ?? []));
  const ids = expected.map(card => card.id);
  assert.deepEqual(needsYouItems(args).map(item => item.approvalId), ids);
  assert.equal(needsYouCount(args), ids.length);
  assert.deepEqual(links, ids.map(id => '#/request/' + encodeURIComponent(id)));
  assert.equal(vm.filters.find(filter => filter.id === 'needs')?.count ?? 0, ids.length);
}

test('a borrower own approval does not create a needs-you item or a Jobs link', () => {
  compare([own], [listed(own)], []);
  compare([own], [], []);
});
test('an incoming approval appears once and still opens its review', () => {
  compare([incoming], [listed(incoming)], [incoming]);
});
test('a mixed approval list counts only the incoming one without requiring a status item', () => {
  compare([own,incoming], [listed(own)], [incoming]);
});
