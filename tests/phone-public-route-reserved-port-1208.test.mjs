import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPhoneAccess} from '../lib/v1/phone-access.mjs';
// Synthetic only: a fake tailscale and a stub store; no real network.
test('the public route skips a port a known circle uses as its address', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'phone-reserved-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const served = new Map(); const calls = [];
  const tailscale = {
    self: async () => ({dnsName: 'host.example.ts.net', addresses: ['100.64.0.1'], funnelPorts: [8443, 10000, 443]}),
    served: async port => served.get(port) ?? null,
    serve: async () => {}, unserve: async () => {},
    funnel: async (port, target) => { calls.push(port); served.set(port, target); },
    unfunnel: async port => { served.delete(port); },
    funnelPorts: self => self.funnelPorts,
  };
  const sessions = {instance: 'x', create: async () => ({secret: 's'}), list: () => [], revoke: async () => {}, verify: () => null, kinds: () => []};
  const access = createPhoneAccess({directory, sessions, tailscale, inbox: () => [], answer: async () => ({}),
    reservedPorts: async dnsName => dnsName === 'host.example.ts.net' ? [8443] : []});
  t.after(() => access.close());
  await access.owner({method: 'POST', parts: ['settings'], input: {enabled: true, publicRoute: true}, browserSession: true});
  assert.deepEqual(calls, [10000]);
  assert.match(access.status().origin, /:10000$/);
});
