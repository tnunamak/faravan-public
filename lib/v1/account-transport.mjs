import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {ok,fault} from './accounts.mjs';

async function boundedBytes(stream,limit,signal) {
  if(!stream)return Buffer.alloc(0);
  const reader=stream.getReader(),chunks=[];let size=0;
  const abort=()=>{void reader.cancel('aborted').catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try {for(;;){signal?.throwIfAborted();const {done,value}=await reader.read();if(done)break;
    size+=value.byteLength;if(size>limit)throw Error('payload_too_large');chunks.push(Buffer.from(value));}
    signal?.throwIfAborted();return Buffer.concat(chunks);
  }catch(error){await reader.cancel().catch(()=>{});throw error;}
  finally{signal?.removeEventListener('abort',abort);reader.releaseLock();}
}

// Streams a provider reply to the guest. Output is delayed by the host secret's length so a credential split across
// chunks is never emitted whole; a match, the byte bound, an idle gap or a revoke ends the stream with an error.
function streamingBody(source,{secret,limit,controller,observe,observeStream,contentType,openaiModel,onObservation,
  diagnostic,reportModel,idleMs=120000,release}) {
  const hold=secret?Buffer.byteLength(secret):0,needle=secret?Buffer.from(secret):null;
  const observeChunk=observeStream?.({contentType,openaiModel,diagnostic});
  const keep=observe&&!observeChunk?[]:null;let kept=0,total=0,tail=Buffer.alloc(0),reader,idle;
  if(diagnostic)diagnostic.observer=observeChunk?'sse':keep&&diagnostic.mime==='json'?'json':'none';
  const bump=()=>{clearTimeout(idle);idle=setTimeout(()=>controller.abort(),idleMs);idle.unref?.();};
  const stop=()=>{clearTimeout(idle);release?.();};
  const fail=(c,error,outcome)=>{
    void reader.cancel().catch(()=>{});stop();
    void reportModel?.(outcome);
    c.error(error);
  };
  return new ReadableStream({
    start(){reader=source.getReader();controller.signal.addEventListener('abort',()=>{
      void reader.cancel('aborted').catch(()=>{});void reportModel?.('aborted');
    },{once:true});bump();},
    async pull(c){
      try {
        const {done,value}=await reader.read();
        if(controller.signal.aborted)return fail(c,new Error('request_aborted'),'aborted');
        if(done){
          if(tail.length)c.enqueue(new Uint8Array(tail));
          if(keep&&kept<=limit&&typeof onObservation==='function'){
            const observation=observe({body:Buffer.concat(keep).toString('utf8'),contentType,diagnostic});
            if(observation)await (reportModel?reportModel('model_recorded',observation):onObservation(observation));
          }
          void reportModel?.(diagnostic.observer==='sse'?'no_terminal':'no_observation');
          stop();c.close();return;
        }
        bump();
        const chunk=Buffer.from(value);total+=chunk.byteLength;
        if(total>limit)return fail(c,new Error('payload_too_large'),'body_limit');
        if(keep&&kept<=limit){keep.push(chunk);kept+=chunk.byteLength;}
        const window=Buffer.concat([tail,chunk]);
        if(needle&&window.includes(needle))return fail(c,new Error('invalid_provider_response'),'body_rejected');
        const terminal=observeChunk?.(chunk);
        if(terminal){
          // Save proof before releasing the event that lets the CLI stop consuming this response.
          await (reportModel?reportModel('model_recorded',terminal,true):onObservation?.(terminal,{terminal:true}));
          if(controller.signal.aborted)return fail(c,new Error('request_aborted'),'aborted');
        }
        const release_=Math.max(0,window.length-Math.max(0,hold-1));
        tail=window.subarray(release_);
        if(release_>0)c.enqueue(new Uint8Array(window.subarray(0,release_)));
      }catch(error){fail(c,error,'read_failed');}
    },
    cancel(reason){clearTimeout(idle);void reader.cancel(reason).catch(()=>{});stop();void reportModel?.('cancelled');},
  });
}
// One finite JSON request, no redirects or retries. Binding comes exclusively
// from the broker. Remote cancellation is never promoted to compute cessation.
export function createAccountTransport({fetch:send=globalThis.fetch,timeoutMs=60000,maxBytes=16*1024*1024}={}) {
  const streams=new Map();
  return {
    async dispatch({request,signal,binding,authorizeSend,observeResponse,observeStream,onObservation,diagnoseModel}) {
      const controller=new AbortController(),streamId=randomUUID();let streaming=false;
      const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(abort,timeoutMs);timer.unref?.();
      const release=()=>{streams.delete(streamId);clearTimeout(timer);signal?.removeEventListener('abort',abort);};
      // Host-local diagnostic data contains only fixed categories and shape flags.
      const diagnostic=diagnoseModel?{route:'other',mime:'missing',observer:'none',http:'no_reply',
        httpModel:false,httpAlternateModel:false,created:false,nestedModel:false,eventModel:false,
        payloadModel:false,terminal:'none',terminalId:false}:null;
      let reported;
      const reportModel=diagnostic?(outcome,observation=null,terminal=false)=>{
        // Proof persistence remains mandatory, even if a diagnostic was already reported.
        if(observation){
          const snapshot={...diagnostic,outcome:diagnostic.outcome??outcome};
          const write=Promise.resolve().then(()=>onObservation?.(observation,{terminal,diagnostic:snapshot}));
          reported??=write.catch(()=>{});
          return write;
        }
        if(reported)return reported;
        // Final diagnostic snapshots are best effort; their storage cannot delay delivery.
        const snapshot={...diagnostic,outcome:diagnostic.outcome??outcome};
        reported=Promise.resolve().then(()=>onObservation?.(null,{terminal:false,diagnostic:snapshot})).catch(()=>{});
        return reported;
      }:null;
      try {
        if(diagnostic){
          const path=new URL(request.url).pathname;
          if(path==='/backend-api/codex/responses')diagnostic.route='responses';
          else if(path==='/backend-api/codex/responses/lite')diagnostic.route='responses_lite';
        }
        const stream=request.body.kind==='empty'?null:request.body.kind==='replayable'?request.body.open():request.body.stream;
        const bytes=await boundedBytes(stream,1024*1024,AbortSignal.any([controller.signal,...(signal?[signal]:[])]));
        const payload=JSON.parse(bytes.toString('utf8'));
        const efforts=[payload.reasoning?.effort,payload.output_config?.effort,payload.reasoning_effort,payload.effort].filter(value=>value!==undefined);
        if(payload.model!==binding.selection.modelId||efforts.some(value=>value!==binding.selection.effortId)||
          (binding.selection.effortId!==null&&efforts.length===0))
          return fault('job_binding_mismatch');
        if(streams.size>=256)return fault('account_busy');
        if(typeof authorizeSend!=='function')return fault('authority_unavailable');
        streams.set(streamId,{keyId:binding.keyId,controller});
        // Bound the final authority read too. A late verifier cannot send:
        // the thunk below rechecks this controller's timeout/abort signal.
        const effect=()=>{
          // The body read and the authority read may each outlive cancellation.
          controller.signal.throwIfAborted();signal?.throwIfAborted();
          return send(request.url,{method:request.method,headers:request.headers,body:bytes,
            signal:AbortSignal.any([controller.signal,...(signal?[signal]:[])]),redirect:'error'});
        };
        const authorized=await new Promise((resolve,reject)=>{
          const stopped=()=>reject(new Error('authorization_aborted'));
          if(controller.signal.aborted){stopped();return;}
          controller.signal.addEventListener('abort',stopped,{once:true});
          Promise.resolve().then(()=>authorizeSend(effect)).then(resolve,reject)
            .finally(()=>controller.signal.removeEventListener('abort',stopped)).catch(()=>{});
        });
        if(!authorized?.ok)return authorized??fault('authority_unavailable');
        const response=authorized.value;
        const secret=request.headers.authorization?.replace(/^Bearer /,'');
        const openaiModel=response.headers.get('openai-model');
        const contentType=response.headers.get('content-type')??'';
        if(diagnostic){
          const mime=contentType.split(';')[0].trim();
          diagnostic.mime=mime==='text/event-stream'?'sse':mime==='application/json'?'json':mime?'other':'missing';
          diagnostic.http=response.ok?'ok':'error';
          diagnostic.httpModel=openaiModel!==null;
          diagnostic.httpAlternateModel=response.headers.has('x-openai-model');
          if(!response.ok)diagnostic.outcome='http_error';
          else if(!response.body)diagnostic.outcome='no_body';
        }
        // Provider headers (cookies, auth challenges, redirects) are never reflected. The body is streamed:
        // bytes are held back by the secret's length so none of the host credential can reach the guest, a total
        // bound applies, and the adapter reads served-model evidence at its protocol's completion boundary.
        const body=response.body?streamingBody(response.body,{secret,limit:maxBytes,controller,
          observe:response.ok&&typeof observeResponse==='function'?observeResponse:null,release,
          observeStream:response.ok?observeStream:null,
          // Only this allowlisted model header reaches the host-side observer, never the guest.
          openaiModel:secret&&openaiModel?.includes(secret)?'':openaiModel,
          contentType,onObservation,diagnostic,reportModel}):null;
        streaming=body!==null;
        if(body)clearTimeout(timer); // the whole-request bound ends at the reply; streaming has idle, size and key bounds
        return ok({streamId,observation:null,response:new Response(body,{status:response.status,
          headers:{'content-type':response.headers.get('content-type')??'application/json'}})});
      }catch{return fault(signal?.aborted?'request_aborted':'auth_temporarily_unavailable');}
      finally{if(!streaming){release();void reportModel?.(controller.signal.aborted?'aborted':'no_reply');}}
    },
    async revokeStreams({keyId}) {
      const unconfirmed=[];
      for(const [id,entry] of streams)if(entry.keyId===keyId){entry.controller.abort();unconfirmed.push(id);}
      return {aborted:[],unconfirmed};
    },
  };
}

// A job key is the only authentication accepted on this route. The local app
// session cannot authorize a provider call. No arbitrary URL is guest supplied.
// One handler serves every guest route (the app listener and the sandbox tunnel).
export function createAccountProxyHandler({providers,broker}) {
  return async function handle({method,url,headers,body,signal,expectedProviderId}) {
    const m=/^\/api\/account-proxy\/([^/?]+)/.exec(url);
    if(!m)return {status:404,headers:{},body:null};
    const providerId=decodeURIComponent(m[1]);
    if(expectedProviderId&&providerId!==expectedProviderId)return {status:403,headers:{'content-type':'application/json'},body:JSON.stringify({code:'job_binding_mismatch'})};
    const found=providers.getProvider(providerId);
    if(!found.ok)return {status:404,headers:{},body:null};
    const destination=found.value.descriptor.destinations[0];
    const endpoint=new URL(url,'http://local');
    const prefix='/api/account-proxy/'+encodeURIComponent(providerId);
    const suffix=endpoint.pathname.slice(prefix.length)||'/';
    const target=new URL(found.value.proxyRequestUrl?.(suffix)??new URL(destination.pathPrefixes[0].replace(/\/$/,'')+suffix,destination.origin).href);
    const key=String(headers.authorization??'').replace(/^Bearer /,'');
    let size=0;
    const limited=body.pipeThrough(new TransformStream({transform(chunk,controller){
      size+=chunk.byteLength;if(size>1024*1024)throw Error('payload_too_large');controller.enqueue(chunk);
    }}));
    const result=await broker.proxy.dispatch({key,signal,request:{method,url:target.href,
      headers:{...headers,'x-faravan-provider-id':providerId},
      body:{kind:'one_shot',stream:limited,dispose:async()=>{if(!limited.locked)await limited.cancel().catch(()=>{});}}}});
    if(!result.ok)return {status:403,headers:{'content-type':'application/json'},body:JSON.stringify({code:result.error.code})};
    const response=result.value.response;
    return {status:response.status,headers:{'content-type':response.headers.get('content-type')??'application/json'},body:response.body};
  };
}

export async function serveAccountProxy({req,res,providerId,providers,broker}) {
  const signal=new AbortController();req.once('aborted',()=>signal.abort());
  res.once('close',()=>{if(!res.writableEnded)signal.abort();});
  const reply=await createAccountProxyHandler({providers,broker})({method:req.method,url:req.url,headers:req.headers,
    body:Readable.toWeb(req),signal:signal.signal,expectedProviderId:providerId});
  res.writeHead(reply.status,reply.headers);
  if(reply.body==null||typeof reply.body==='string'){res.end(reply.body??undefined);return;}
  try {for await(const chunk of reply.body){if(!res.write(chunk))await new Promise(resolve=>res.once('drain',resolve));}res.end();}
  catch{res.destroy();}
}
