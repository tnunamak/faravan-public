// SSE framing and replay share a byte budget: JSON character counts omit UTF-8
// expansion and the transport envelope.
export const EVENT_REPLAY_BYTES=512*1024;
const cursor=value=>Number.isSafeInteger(value)&&value>=0;
export function eventFrame(event){
  if(!cursor(event?.id)||typeof event.type!=='string'||!event.type||/[\r\n\0]/.test(event.type))throw new TypeError('Invalid event header');
  return 'id: '+event.id+'\nevent: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n';
}
export function createEventReplay({initialId=0}={}) {
  const rows=[];let bytes=0,latest=initialId,trimmedThrough=initialId,latestReadiness=0;
  return {
    // A transcript chunk goes to open streams only. Pages read transcripts themselves, so chunks are not kept for
    // replay, where a busy job would push job and approval events out of the window. Readiness is not activity,
    // but a reconnect that missed a readiness signal needs a fresh snapshot.
    append(event){const frame=eventFrame(event);latest=event.id;
      if(event.type==='readiness'){latestReadiness=event.id;return frame;}
      if(event.type==='lending'&&event.data?.status==='transcript')return frame;
      rows.push({event:structuredClone(event),frame});bytes+=Buffer.byteLength(frame);
      while(rows.length>2000||bytes>EVENT_REPLAY_BYTES){const removed=rows.shift();bytes-=Buffer.byteLength(removed.frame);trimmedThrough=Math.max(trimmedThrough,removed.event.id);}
      return frame;
    },
    framesAfter(after){
      // A fresh subscriber starts at zero and can replay all retained activity.
      // Only a reconnect can have missed a live-only readiness notification.
      // The retained tail cannot explain a gap. One full read catches the tab up;
      // its new cursor starts at the live edge on this same open stream.
      if(!cursor(after)||after<trimmedThrough||after>latest||(after>0&&after<latestReadiness))return [eventFrame({id:latest,type:'reset',data:{refresh:true}})];
      return rows.filter(row=>row.event.id>after).map(row=>row.frame);
    },
    since(after){return rows.filter(row=>row.event.id>after).map(row=>structuredClone(row.event));},
  };
}
