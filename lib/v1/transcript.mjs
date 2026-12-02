// Presentation only: never use these lossy lines to build a signed result or receipt.
import {StringDecoder} from 'node:string_decoder';

const MAX_LINE_BYTES=16*1024-1; // Leave room for the newline.
const MAX_TRANSCRIPT_BYTES=256*1024;
const MAX_PENDING_CHARS=1024*1024;
const MARKER=' [transcript line truncated]';
const copyText=text=>Buffer.from(text,'utf16le').toString('utf16le');

// Placeholder bytes count the UTF-8 base64 payload removed, not decoded media bytes.
function omitMedia(_key,value) {
  if(!value||typeof value!=='object')return value;
  if(['image','document'].includes(value.type)&&value.source?.type==='base64'&&typeof value.source.data==='string')
    return {type:value.type,omitted:true,media_type:value.source.media_type??null,bytes:Buffer.byteLength(value.source.data)};
  // Codex/Responses image and file content can carry a base64 data URL.
  if(['input_image','image_url','input_file'].includes(value.type)) {
    const url=value.image_url?.url??value.image_url??value.file_data;
    if(typeof url==='string') {
      const match=/^data:([^;,]+);base64,([\s\S]*)$/.exec(url);
      if(match)return {type:value.type,omitted:true,media_type:match[1],bytes:Buffer.byteLength(match[2])};
    }
  }
  return value;
}

function displayLine(line, originalBytes=null) {
  let text=line,changed=false;
  if(originalBytes===null){
    try {
      const event=JSON.parse(line);
      const sanitized=JSON.stringify(event,(key,value)=>{
        const result=omitMedia(key,value);
        if(result!==value)changed=true;
        return result;
      });
      if(changed)text=sanitized;
    }catch{} // Providers can also emit plain text.
  }else if(/^\s*[\[{]/.test(line)){
    // Without the rest of a structured record we cannot distinguish text from media.
    text='';
  }
  const bytes=originalBytes??Buffer.byteLength(text);
  if(bytes<=MAX_LINE_BYTES)return {text,truncated:false};
  // Cutting serialized JSON directly would leave an invalid record. Wrap its head
  // as a text message, so the feed can still show it. Measure after JSON escaping.
  const record=head=>JSON.stringify({type:'assistant',message:{content:[{type:'text',text:head+MARKER}]},truncated:true,bytes});
  let low=0,high=Math.min(text.length,MAX_LINE_BYTES);
  while(low<high) {
    const middle=Math.ceil((low+high)/2);
    if(Buffer.byteLength(record(text.slice(0,middle)))<=MAX_LINE_BYTES)low=middle;
    else high=middle-1;
  }
  // Do not cut a UTF-16 surrogate pair.
  if(low>0&&/[\uD800-\uDBFF]/.test(text[low-1]))low--;
  return {text:record(text.slice(0,low)),truncated:true};
}

/** Frame each stream separately; retain a byte-bounded tail of complete display lines. */
export function createTranscriptBuffer() {
  const pending=new Map(),decoders=new Map(),lines=[];
  let bytes=0,truncated=false;
  const appendLine=pendingLine=>{
    const display=displayLine(pendingLine.head,pendingLine.bytes),text=copyText(display.text+'\n');
    truncated ||= display.truncated;
    lines.push(text);bytes+=Buffer.byteLength(text);
    while(bytes>MAX_TRANSCRIPT_BYTES) {
      bytes-=Buffer.byteLength(lines.shift());truncated=true;
    }
    return text;
  };
  return {
    append(chunk,stream='stdout') {
      let decoder=decoders.get(stream);
      let decoded;
      if(chunk instanceof Uint8Array) {
        if(!decoder){decoder=new StringDecoder('utf8');decoders.set(stream,decoder);}
        decoded=decoder.write(chunk);
      } else {
        decoded=(decoder?.end()??'')+String(chunk??'');
        decoders.delete(stream);
      }
      const newLine=()=>({head:'',bytes:null,last:NaN});
      let line=pending.get(stream)??newLine();
      let start=0,index,out='';
      const appendSegment=end=>{
        if(end===start)return;
        const kept=Math.min(end-start,MAX_PENDING_CHARS-line.head.length);
        if(line.bytes!==null||kept<end-start){
          line.bytes=(line.bytes??Buffer.byteLength(line.head))+Buffer.byteLength(decoded.slice(start,end));
          // JS string chunks can split a surrogate pair. Count it as one UTF-8 code point.
          const next=decoded.charCodeAt(start);
          if(line.last>=0xd800&&line.last<=0xdbff&&next>=0xdc00&&next<=0xdfff)line.bytes-=2;
        }
        if(kept){
          const part=decoded.slice(start,start+kept);
          line.head+=decoded.length-kept>64*1024?copyText(part):part;
        }
        line.last=decoded.charCodeAt(end-1);
      };
      while((index=decoded.indexOf('\n',start))>=0) {
        appendSegment(index);
        out+=appendLine(line);
        line=newLine();start=index+1;
      }
      appendSegment(decoded.length);
      if(line.head)pending.set(stream,line);else pending.delete(stream);
      return out;
    },
    snapshot() {
      // A provider need not end its last line with a newline. Render pending data
      // without consuming it: later chunks can still complete the same JSON record.
      const tail=[...lines];
      let size=bytes,trimmed=truncated;
      for(const line of pending.values()) {
        const display=displayLine(line.head,line.bytes);
        if(tail.length&&!tail.at(-1).endsWith('\n')){tail.push('\n');size++;}
        tail.push(display.text);size+=Buffer.byteLength(display.text);trimmed ||= display.truncated;
      }
      while(size>MAX_TRANSCRIPT_BYTES){size-=Buffer.byteLength(tail.shift());trimmed=true;}
      return {text:tail.join(''),truncated:trimmed};
    },
  };
}
