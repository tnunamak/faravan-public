import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {resultOutputView} from '../lib/v1/result-output.mjs';
async function archive(t){
  const dir=await mkdtemp(join(tmpdir(),'result-footer-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'faravan-output'),{recursive:true});await writeFile(join(dir,'faravan-output','notes.md'),'notes');
  return execFileSync('tar',['-czf','-','.'],{cwd:dir});
}
const message={type:'assistant',message:{content:[{type:'text',text:'The branch is ready.'}]}};
const view=(bytes,result)=>resultOutputView({bytes,output:{kind:'message'},digest:'finish',
  transcript:[message,{type:'result',subtype:'success',result}].map(row=>JSON.stringify(row)).join('\n')});
test('an empty success footer does not erase the answer shown to the borrower',async t=>{
  const page=view(await archive(t),' \n  ');
  assert.equal(page.message.markdown,'The branch is ready.');
  assert.equal(page.warning,'');
});
test('a success footer with a real answer still takes precedence',async t=>{
  assert.equal(view(await archive(t),'Final answer.').message.markdown,'Final answer.');
});
