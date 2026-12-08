// Coordinator drain / switch-to-this-copy (synthetic names and addresses only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtemp, rm, stat, symlink, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  writeDrainSecret, readDrainSecret, drainSecretPath, createDrainController,
  requestCoordinatorDrain, switchCoordinatorNow, startReplacementAfterDrain,
  drainRefusesAdmission, DRAIN_PATH, SWITCH_NOW_PATH,
} from '../lib/v1/loopback-security.mjs';

async function home(t) {
  const dir = await mkdtemp(join(tmpdir(), 'faravan-drain-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
// A stand-in coordinator: drain endpoints plus a claim/submit admission probe
// using the same gate predicate the v1 server applies to claim/submit routes.
async function coordinator(t, { running = 1 } = {}) {
  const dir = await home(t);
  const secret = writeDrainSecret(dir);
  const state = { running, shutdowns: [], claims: 0, submissions: 0, completions: 0 };
  const controller = createDrainController({
    secret: secret.secret,
    runningJobs: () => state.running,
    shutdown: reason => { state.shutdowns.push(reason); server.close(); },
    pollMs: 5,
  });
  const server = createServer(async (req, res) => {
    if (await controller.handle(req, res)) return;
    const route = req.url;
    if (controller.gate.draining && drainRefusesAdmission(req.method, route)) {
      res.writeHead(503, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ code: 'draining' }));
    }
    if (route === '/claim') state.claims++;
    if (route === '/jobs') state.submissions++;
    if (route === '/complete') state.completions++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { dir, secret, state, controller, port: server.address().port, server };
}
const call = (port, path, headers = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers }, res => {
    let body = ''; res.on('data', c => body += c);
    res.on('end', () => resolve({ status: res.statusCode, body: body ? JSON.parse(body) : null }));
  });
  req.on('error', reject); req.end();
});
const waitFor = async fn => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 5)); } assert.fail('timed out waiting'); };

test('drain stops claims and submissions at once, reports the running count, and exits only after the job ends', async t => {
  const c = await coordinator(t, { running: 1 });
  const result = await requestCoordinatorDrain({ home: c.dir, address: { host: '127.0.0.1', port: c.port } });
  assert.equal(result.outcome, 'draining');
  assert.equal(result.running_jobs, 1);
  assert.equal((await call(c.port, '/claim')).status, 503);
  assert.equal((await call(c.port, '/jobs')).status, 503);
  assert.equal(c.state.claims, 0); assert.equal(c.state.submissions, 0);
  // Completion traffic still gets through while draining.
  assert.equal((await call(c.port, '/complete')).status, 200);
  assert.equal(c.state.completions, 1);
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(c.state.shutdowns, [], 'no exit while the job still runs');
  c.state.running = 0;
  await waitFor(() => c.state.shutdowns.length === 1);
  assert.deepEqual(c.state.shutdowns, ['drain']);
});

test('switch now cuts the running job off and exits; both requests are refused without the secret', async t => {
  const c = await coordinator(t, { running: 2 });
  assert.equal((await call(c.port, DRAIN_PATH)).status, 403);
  assert.equal((await call(c.port, SWITCH_NOW_PATH)).status, 403);
  assert.equal(c.controller.gate.draining, false);
  assert.equal((await call(c.port, '/claim')).status, 200, 'still taking jobs after refusals');
  const drained = await requestCoordinatorDrain({ home: c.dir, address: { host: '127.0.0.1', port: c.port } });
  assert.equal(drained.running_jobs, 2);
  const switched = await switchCoordinatorNow({ home: c.dir, address: { host: '127.0.0.1', port: c.port },
    verifyGone: async () => c.state.shutdowns.length > 0 });
  assert.equal(switched.outcome, 'stepped_down');
  assert.equal(switched.running_jobs, 2);
  assert.deepEqual(c.state.shutdowns, ['switch_now']);
});

test('wrong secret and a circle-signed request without the secret are refused', async t => {
  const c = await coordinator(t, { running: 0 });
  assert.equal((await call(c.port, DRAIN_PATH, { 'x-faravan-drain-secret': 'A'.repeat(43) })).status, 403);
  assert.equal((await call(c.port, DRAIN_PATH, { 'sparekin-proof': 'synthetic-circle-proof' })).status, 403);
  assert.equal(c.controller.gate.draining, false);
  assert.deepEqual(c.state.shutdowns, []);
});

test('a request not arriving over loopback is refused', async t => {
  const dir = await home(t);
  const secret = writeDrainSecret(dir);
  let shutdowns = 0;
  const controller = createDrainController({ secret: secret.secret, runningJobs: () => 0, shutdown: () => shutdowns++ });
  const res = { status: null, writeHead(s) { this.status = s; }, end() {} };
  const handled = await controller.handle(
    { method: 'POST', url: DRAIN_PATH, headers: { 'x-faravan-drain-secret': secret.secret, host: '127.0.0.1' },
      socket: { remoteAddress: '192.0.2.10' } }, res);
  assert.equal(handled, true);
  assert.equal(res.status, 403);
  assert.equal(controller.gate.draining, false);
  assert.equal(shutdowns, 0);
});

test('secret file is mode 0600, differs on a second start, and is removed on exit; a symlink is refused', async t => {
  const dir = await home(t);
  const first = writeDrainSecret(dir);
  assert.equal((await stat(drainSecretPath(dir))).mode & 0o777, 0o600);
  assert.equal(readDrainSecret(dir), first.secret);
  const second = writeDrainSecret(dir);
  assert.notEqual(second.secret, first.secret);
  first.clear();
  assert.equal(readDrainSecret(dir), second.secret, 'a prior incarnation cannot clear the current secret');
  second.clear();
  assert.equal(readDrainSecret(dir), null);
  const target = join(dir, 'elsewhere'); await writeFile(target, 'x'); await chmod(target, 0o600);
  await symlink(target, drainSecretPath(dir));
  assert.throws(() => writeDrainSecret(dir), /drain secret/);
  assert.equal(readDrainSecret(dir), null, 'an unsafe secret file is never read as a secret');
});

test('an old coordinator without the secret file gives unsupported and starts nothing', async t => {
  const dir = await home(t);
  let started = 0;
  const result = await requestCoordinatorDrain({ home: dir, address: { host: '127.0.0.1', port: 9 } });
  assert.equal(result.outcome, 'unsupported');
  const startedResult = await startReplacementAfterDrain({ drain: result, verifyGone: async () => true,
    start: async () => { started++; } });
  assert.equal(startedResult.started, false);
  assert.equal(started, 0);
});

test('a not-found or dropped response never authorizes starting the replacement', async t => {
  const dir = await home(t); writeDrainSecret(dir);
  const old = createServer((req, res) => { res.writeHead(404); res.end('{}'); });
  await new Promise(r => old.listen(0, '127.0.0.1', r)); t.after(() => old.close());
  const result = await requestCoordinatorDrain({ home: dir, address: { host: '127.0.0.1', port: old.address().port } });
  assert.equal(result.outcome, 'unsupported');
  let started = 0;
  await startReplacementAfterDrain({ drain: result, verifyGone: async () => true, start: async () => { started++; } });
  assert.equal(started, 0);
  // Positive acceptance but the listener is still there: still no start.
  const accepted = { outcome: 'draining', running_jobs: 0, accepted: true };
  const blocked = await startReplacementAfterDrain({ drain: accepted, verifyGone: async () => false,
    signal: AbortSignal.timeout(50), start: async () => { started++; } });
  assert.equal(blocked.started, false); assert.equal(started, 0);
  const ok = await startReplacementAfterDrain({ drain: accepted, verifyGone: async () => true,
    start: async () => { started++; return 'ready'; } });
  assert.equal(ok.started, true); assert.equal(started, 1);
});

test('the client never sends the secret to a non-loopback address', async t => {
  const dir = await home(t); writeDrainSecret(dir);
  const result = await requestCoordinatorDrain({ home: dir, address: { host: '192.0.2.10', port: 8787 } });
  assert.equal(result.outcome, 'refused');
});
