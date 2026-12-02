import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {zipFiles} from '../lib/v1/source-ingest.mjs';
test('a ZIP comment that resembles a directory footer is still a comment',()=>{
  const note=Buffer.concat([Buffer.from('Project note: '),Buffer.from([0x50,0x4b,0x05,0x06]),Buffer.alloc(24,0x41)]);
  const footer=Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50); footer.writeUInt16LE(note.length,20);
  assert.doesNotThrow(()=>assert.deepEqual(zipFiles(Buffer.concat([footer,note])),{files:[],omitted:[],bytes:0}));
});
