import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,cpSync,rmSync,symlinkSync,unlinkSync,chmodSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {assertPublicWire,assertPublicTree} from '../scripts/check-public-wire.mjs';
function fixture(t) {
 const root=mkdtempSync(join(tmpdir(),'public-wire-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const source=join(root,'source'),output=join(root,'public');mkdirSync(join(source,'lib'),{recursive:true});
 const git=(...args)=>execFileSync('git',['-C',source,...args],{encoding:'utf8'}).trim();
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 const text="export const schema='sparekin.roster.v1';\nexport const domain='sparekin/roster/v1\\0';\nexport const protocol='sparekin.member-origin.v1';\n";
 writeFileSync(join(source,'lib/wire.mjs'),text);symlinkSync('wire.mjs',join(source,'lib/alias.mjs'));
 git('add','lib');git('commit','-qm','Synthetic wire fixture');const commit=git('rev-parse','HEAD');
 mkdirSync(output);cpSync(join(source,'lib'),join(output,'lib'),{recursive:true,verbatimSymlinks:true});
 return {source,output,git,commit,text};
}
test('public export preserves all source bytes, including computed wire identifiers and aliases',t=>{
 const f=fixture(t);const result=assertPublicWire(f.source,f.commit,f.output);assert.equal(result.files,2);assert.match(result.sha256,/^[a-f0-9]{64}$/);
});
for(const value of ['sparekin.roster.v1','sparekin/roster/v1','sparekin.member-origin.v1'])test('export refuses rewritten wire identifier '+value,t=>{
 const f=fixture(t);writeFileSync(join(f.output,'lib/wire.mjs'),f.text.replace(value,value.replace('sparekin','faravan')));
 assert.throws(()=>assertPublicWire(f.source,f.commit,f.output),/wire\/runtime bytes differ/);
});
test('export refuses omitted or extra wire inputs and changed symlink targets',t=>{
 const f=fixture(t);unlinkSync(join(f.output,'lib/alias.mjs'));assert.throws(()=>assertPublicWire(f.source,f.commit,f.output),/file set differs/);
 symlinkSync('other.mjs',join(f.output,'lib/alias.mjs'));assert.throws(()=>assertPublicWire(f.source,f.commit,f.output),/bytes differ/);
 unlinkSync(join(f.output,'lib/alias.mjs'));symlinkSync('wire.mjs',join(f.output,'lib/alias.mjs'));
 writeFileSync(join(f.output,'lib/extra.mjs'),'extra');assert.throws(()=>assertPublicWire(f.source,f.commit,f.output),/file set differs/);
});
test('export refuses a changed executable mode even when all bytes match',t=>{
 const f=fixture(t);chmodSync(join(f.output,'lib/wire.mjs'),0o755);
 assert.throws(()=>assertPublicWire(f.source,f.commit,f.output),/bytes differ/);
});
test('release check refuses missing private-export tree or a different committed release tree',t=>{
 const f=fixture(t),tree=f.git('rev-parse','HEAD^{tree}');assert.equal(assertPublicTree(f.source,tree),tree);
 assert.throws(()=>assertPublicTree(f.source,undefined),/required/);
 writeFileSync(join(f.source,'lib/wire.mjs'),f.text.replaceAll('sparekin','faravan'));assert.throws(()=>assertPublicTree(f.source,tree),/worktree differs/);
 f.git('add','lib');f.git('commit','-qm','Synthetic renamed wire');
 assert.throws(()=>assertPublicTree(f.source,tree),/differs from accepted private export/);
});
test('every release build job requires private-export tree identity before packaging',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/release-macos.yml',import.meta.url),'utf8');
 assert.match(workflow,/source_tree:\n\s+description:[^\n]+\n\s+required: true/);
 assert.equal((workflow.match(/name: Verify accepted private wire and runtime identity/g)??[]).length,4);
 assert.equal((workflow.match(/node scripts\/check-public-wire\.mjs --expected-tree "\$EXPECTED_SOURCE_TREE"/g)??[]).length,8);
 assert.match(workflow,/SPAREKIN_PREVIEW_LABEL:.*contains\(inputs\.version, '-preview\.'\).*'20261028'/);
});

test('trusted workflow rejects a mismatched source even when its checker is a no-op',t=>{
 const f=fixture(t),expected=f.git('rev-parse','HEAD^{tree}');
 mkdirSync(join(f.source,'scripts'));
 writeFileSync(join(f.source,'scripts/check-public-wire.mjs'),"import {writeFileSync} from 'node:fs';writeFileSync(process.env.CHECK_MARKER,'ran');\n");
 f.git('add','scripts');f.git('commit','-qm','Synthetic unchecked source');
 const workflow=readFileSync(new URL('../.github/workflows/release-macos.yml',import.meta.url),'utf8');
 const script=workflow.match(/name: Require an immutable source commit[\s\S]*?        run: \|\n([\s\S]*?)        shell: bash/)[1].replace(/^          /gm,'');
 const marker=join(f.source,'..','executed');
 const args=['-e','-o','pipefail','-c',script+'\nnode scripts/check-public-wire.mjs'];
 const env={...process.env,SOURCE_COMMIT:f.git('rev-parse','HEAD'),EXPECTED_SOURCE_TREE:expected,CHECK_MARKER:marker};
 assert.throws(()=>execFileSync('bash',args,{cwd:f.source,env,stdio:'ignore'}));
 assert.equal(existsSync(marker),false,'no code from mismatched source may execute');
 execFileSync('bash',args,{cwd:f.source,env:{...env,EXPECTED_SOURCE_TREE:f.git('rev-parse','HEAD^{tree}')},stdio:'ignore'});
 assert.equal(readFileSync(marker,'utf8'),'ran','matching accepted tree reaches its next step');
});
