// A circle made on an earlier home-network version signed an http:// address. This version only accepts https for a LAN circle.
// Ruling: keep the https rule; the steward (the holder of the circle root key) re-signs the circle to its https address at the
// next epoch, and members accept it through the ordinary signed roster record. No person has to do anything.
// The fixture is a real signed roster from an earlier version (public data: names, public keys, signature).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPublicKey, generateKeyPairSync, randomUUID} from 'node:crypto';
import {createRoster, fingerprint, verifyRoster} from '../lib/protocol/index.mjs';

const legacy = JSON.parse(readFileSync(new URL('./fixtures/lan-http-legacy-roster-1207.json', import.meta.url), 'utf8'));
const MODULE = '../lib/protocol/legacy-lan.mjs';

test('control: today an http LAN roster is refused to sign and to verify', () => {
  const {privateKey} = generateKeyPairSync('ed25519');
  assert.throws(() => createRoster({circle: randomUUID(), epoch: 1, members: [], issued_at: '2026-12-01T00:00:00Z',
    coordinator: 'http://10.23.4.5:9000', lan_mode: true}, privateKey));
  const result = verifyRoster(legacy.current, {rootFingerprint: legacy.current.signature.key_id, circle: legacy.current.payload.circle,
    now: () => Date.parse('2026-12-02T00:00:00Z') / 1000});
  assert.equal(result.ok, false, 'the old http roster no longer verifies');
});

test('upgrade reader: a stored earlier-version http LAN roster can be read, read-only, and its signature is checked', async () => {
  const {readLegacyLanRoster} = await import(MODULE);
  const view = readLegacyLanRoster(legacy.current);
  assert.equal(view.epoch, 2);
  assert.equal(view.coordinator, 'http://192.168.1.50:8787');
  assert.equal(view.members.length, 2);
  assert.equal(view.rootFingerprint, legacy.current.signature.key_id);
  const tampered = structuredClone(legacy.current);
  tampered.payload.members.pop();
  assert.throws(() => readLegacyLanRoster(tampered), /signature|root/i, 'a changed roster is refused');
});

test('steward re-sign: the same members move to the https address at the next epoch, and members accept it', async () => {
  const {resignLanRosterToHttps} = await import(MODULE);
  const {privateKey} = generateKeyPairSync('ed25519');
  const circle = randomUUID();
  const members = legacy.current.payload.members;
  const view = {circle, epoch: 2, coordinator: 'http://192.168.1.50:8787', members, rootFingerprint: fingerprint(createPublicKey(privateKey))};
  const next = resignLanRosterToHttps(view, privateKey, {now: () => Date.parse('2026-12-02T00:00:00Z') / 1000});
  assert.equal(next.payload.epoch, 3);
  assert.equal(next.payload.coordinator, 'https://192.168.1.50:8787');
  assert.equal(next.payload.lan_mode, true);
  assert.deepEqual(next.payload.members, members, 'nobody is added or removed');
  const accepted = verifyRoster(next, {rootFingerprint: next.signature.key_id, circle, highestAcceptedEpoch: 2,
    now: () => Date.parse('2026-12-02T00:00:00Z') / 1000});
  assert.equal(accepted.ok, true, 'a member that accepted epoch 2 accepts epoch 3');
});

test('the https rule stays: a new http LAN roster is still refused', async () => {
  const {resignLanRosterToHttps} = await import(MODULE);
  const {privateKey} = generateKeyPairSync('ed25519');
  assert.throws(() => resignLanRosterToHttps({circle: randomUUID(), epoch: 1, coordinator: 'http://8.8.8.8:9000', members: [], rootFingerprint: fingerprint(createPublicKey(privateKey))}, privateKey),
    /private|lan|origin/i, 'only a private network address is re-signed');
});

test('only this circle\'s own root key re-signs: a roster from another root is never signed by the steward', async () => {
  const {resignLanRosterToHttps} = await import(MODULE);
  const {privateKey} = generateKeyPairSync('ed25519');
  assert.throws(() => resignLanRosterToHttps({circle: randomUUID(), epoch: 2, coordinator: 'http://192.168.1.50:8787', members: [],
    rootFingerprint: legacy.current.signature.key_id}, privateKey), /root key/i);
});
