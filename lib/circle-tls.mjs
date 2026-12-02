/** TLS authenticated by a device key. Never release an HTTP request until its peer pin matches. */
import https from 'node:https';
import tls from 'node:tls';
import {Readable} from 'node:stream';
import {deviceCertificate} from './tls-cert.mjs';
import {exportPublicKey, fingerprint} from './protocol/encoding.mjs';

export function deviceTlsOptions(privateKey) {
  return {key:privateKey.export({type:'pkcs8',format:'pem'}),cert:deviceCertificate(privateKey),minVersion:'TLSv1.3'};
}
export function peerDeviceId(socket) {
  const key=socket.getPeerX509Certificate()?.publicKey;
  return key?.asymmetricKeyType==='ed25519'?fingerprint(exportPublicKey(key)):null;
}

// No pooling or TLS session resumption: each request checks the current signed pin.
export function pinnedFetch(url, options={}, {key, pin}={}) {
  if(!/^sha256:[0-9a-f]{64}$/.test(pin??''))return Promise.reject(Object.assign(new Error('tls_pin_required'),{code:'tls_pin_required'}));
  const agent=new https.Agent({maxCachedSessions:0});
  agent.createConnection=(connection,callback)=>{
    const socket=tls.connect({...connection,...(key?deviceTlsOptions(key):{}),minVersion:'TLSv1.3',rejectUnauthorized:false},()=>{
      const peerKeyId=peerDeviceId(socket);
      if(peerKeyId!==pin)socket.destroy(Object.assign(new Error('tls_pin_mismatch'),{code:'tls_pin_mismatch',peerKeyId}));
      else {socket.removeListener('error',failed);callback(null,socket);}
    });
    const failed=error=>callback(error);socket.once('error',failed);
    // Do not return the socket: Agent must wait for the authenticated callback.
  };
  return new Promise((resolve,reject)=>{
    const request=https.request(url,{agent,method:options.method??'GET',headers:options.headers,signal:options.signal},response=>{
      const headers=new Headers();for(const [name,value] of Object.entries(response.headers))if(value!==undefined)headers.set(name,Array.isArray(value)?value.join(', '):value);
      const empty=options.method==='HEAD'||[204,205,304].includes(response.statusCode);
      if(empty)response.resume();
      resolve(new Response(empty?null:Readable.toWeb(response),{status:response.statusCode,headers}));
    });
    request.once('error',error=>{agent.destroy();reject(error);});
    request.end(options.body);
  });
}
