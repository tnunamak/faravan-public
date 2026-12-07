// Upgrade path for a circle an earlier version created on a home network with an http:// address. This version accepts only
// https for such a circle, so the steward (the holder of the circle root key) signs the same circle again at its https address,
// one epoch later. Members accept that roster the ordinary way: a root-signed roster with a higher epoch.
import {createPublicKey} from 'node:crypto';
import {createRoster, fingerprint, verifyLegacyLanRosterSignature} from './index.mjs';

function privateHost(hostname) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(hostname);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Verify and read a stored http LAN roster. Read-only: the result is not a valid roster for any other use. */
export function readLegacyLanRoster(envelope) {
  const checked = verifyLegacyLanRosterSignature(envelope);
  if (!checked.ok) throw new Error('legacy roster refused: ' + (checked.code ?? 'signature') + ' (signature or root mismatch)');
  const p = checked.payload;
  return {circle: p.circle, epoch: p.epoch, coordinator: p.coordinator, members: p.members, rootFingerprint: checked.key_id,
    ...(p.coordinator_key_id !== undefined ? {coordinatorKeyId: p.coordinator_key_id} : {}), ...(p.profile !== undefined ? {profile: p.profile} : {})};
}

/** The https address that replaces an earlier version's http LAN address: the same host and port. Only a private network address. */
export function lanHttpsOrigin(coordinator) {
  const url = new URL(coordinator);
  if (url.protocol !== 'http:' || !privateHost(url.hostname)) throw new Error('only a private network address is moved to https (lan origin)');
  // URL.port omits the scheme's default. A bare HTTP origin still owns port 80, not 443.
  const port = url.port || '80';
  return new URL('https://' + url.hostname + ':' + port).origin;
}

/** The roster the steward signs at the next epoch: same members, same host and port, https. Only a private network address. */
export function resignLanRosterToHttps(view, rootPrivateKey, {now = () => Math.floor(Date.now() / 1000)} = {}) {
  // Only the holder of this circle's own root key may sign the next epoch; a roster from another root is never re-signed.
  if (fingerprint(createPublicKey(rootPrivateKey)) !== view.rootFingerprint) throw new Error('the signing key is not this circle root key');
  const coordinator = lanHttpsOrigin(view.coordinator);
  const issued_at = new Date(now() * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  return createRoster({circle: view.circle, epoch: view.epoch + 1, members: view.members, issued_at,
    coordinator, lan_mode: true, ...(view.coordinatorKeyId !== undefined ? {coordinator_key_id: view.coordinatorKeyId} : {}),
    ...(view.profile !== undefined ? {profile: view.profile} : {})}, rootPrivateKey);
}
