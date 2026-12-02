#!/usr/bin/env node
// Comparing every exported byte also covers computed protocol identifiers and signature domains.
import {execFileSync} from 'node:child_process';
import {readFileSync,readlinkSync,lstatSync,readdirSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {isPublic} from './public-tree.mjs';
const git=(root,...args)=>execFileSync('git',['-C',root,...args],{maxBuffer:256*1024*1024,env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1'}});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function files(root,prefix='') {
  return readdirSync(join(root,prefix)).flatMap(name=>{
    const path=prefix?prefix+'/'+name:name;
    return lstatSync(join(root,path)).isDirectory()?files(root,path):[path];
  }).sort();
}
export function assertPublicWire(source,commit,output) {
  if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Full accepted source commit required');
  const rows=git(source,'ls-tree','-rz',commit).toString().split('\0').filter(Boolean).map(row=>{
    const [header,path]=row.split('\t');return {mode:header.split(' ')[0],path};
  }).filter(row=>isPublic(row.path)).sort((a,b)=>a.path.localeCompare(b.path));
  if(JSON.stringify(rows.map(row=>row.path).sort())!==JSON.stringify(files(output)))throw Error('Public wire/runtime file set differs from accepted source');
  const entries=rows.map(({path,mode})=>{
    const target=join(output,path),stat=lstatSync(target);
    const actualMode=stat.isSymbolicLink()?'120000':stat.isFile()?((stat.mode&0o100)?'100755':'100644'):null;
    const expected=git(source,'show',commit+':'+path);
    const actual=stat.isSymbolicLink()?readlinkSync(target,{encoding:'buffer'}):readFileSync(target);
    if(mode!==actualMode||!expected.equals(actual))throw Error('Public wire/runtime bytes differ from accepted source: '+path);
    return {path,mode,sha256:hash(expected)};
  });
  return {files:entries.length,sha256:hash(Buffer.from(JSON.stringify(entries)))};
}
export function assertPublicTree(root,expected) {
  if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expected??''))throw Error('Expected tree from accepted private export is required');
  const actual=git(root,'rev-parse','HEAD^{tree}').toString().trim();
  if(actual!==expected)throw Error('Release tree differs from accepted private export; wire/runtime identity not established');
  if(git(root,'status','--porcelain','--untracked-files=no').length)throw Error('Release worktree differs from its accepted tree; wire/runtime identity not established');
  return actual;
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  try {
    if(process.argv.length!==4||process.argv[2]!=='--expected-tree')throw Error('Usage: check-public-wire.mjs --expected-tree TREE');
    const tree=assertPublicTree(resolve(dirname(fileURLToPath(import.meta.url)),'..'),process.argv[3]);
    console.log('Accepted private export matches every release file, including all wire identifiers: '+tree);
  }catch(error){console.error(error.message);process.exitCode=1;}
}
