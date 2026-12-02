// A single self-signed Ed25519 X.509 certificate; identity is the device key, not its DNS name.
import crypto from 'node:crypto';
const len=n=>n<128?Buffer.from([n]):n<256?Buffer.from([0x81,n]):Buffer.from([0x82,n>>8,n&255]);
const tlv=(t,b)=>Buffer.concat([Buffer.from([t]),len(b.length),b]);
const seq=(...x)=>tlv(0x30,Buffer.concat(x)), set=(...x)=>tlv(0x31,Buffer.concat(x));
const oid=hex=>tlv(0x06,Buffer.from(hex,'hex'));
const utc=d=>tlv(0x18,Buffer.from(d.toISOString().replace(/[-:T]/g,'').slice(0,14)+'Z'));
const ED='2b6570'; // 1.3.101.112
export function deviceCertificate(priv){
  const pub=crypto.createPublicKey(priv);
  const spki=pub.export({type:'spki',format:'der'});
  const name=seq(set(seq(oid('550403'),tlv(0x0c,Buffer.from('faravan-device')))));
  const alg=seq(oid(ED));
  const tbs=seq(tlv(0xa0,tlv(0x02,Buffer.from([2]))),tlv(0x02,Buffer.concat([Buffer.from([1]),crypto.randomBytes(15)])),alg,name,seq(utc(new Date(Date.now()-864e5)),utc(new Date('2099-01-01'))),name,spki);
  const sig=crypto.sign(null,tbs,priv);
  const der=seq(tbs,alg,tlv(0x03,Buffer.concat([Buffer.from([0]),sig])));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
}
