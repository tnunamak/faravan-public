import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, X509Certificate, createPublicKey} from 'node:crypto';
import {deviceCertificate} from '../lib/tls-cert.mjs';

test('device certificate parses, verifies itself and contains exactly the device key', () => {
  const {privateKey}=generateKeyPairSync('ed25519');
  const cert=new X509Certificate(deviceCertificate(privateKey));
  assert.equal(cert.issuer,cert.subject);
  assert(cert.verify(createPublicKey(privateKey)));
  assert.deepEqual(cert.publicKey.export({type:'spki',format:'der'}),createPublicKey(privateKey).export({type:'spki',format:'der'}));
});
