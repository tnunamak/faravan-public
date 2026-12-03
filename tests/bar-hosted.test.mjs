import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {parse} from 'yaml';
import {candidateAsset,verifyDownload} from '../scripts/bar-hosted-install.mjs';

const sha='a'.repeat(40),bytes=Buffer.from('candidate package');
const deb={file:'faravan.deb',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
const mac={...deb,url:'https://example.test/faravan.zip',platform:'darwin',arch:'universal',kind:'macos-app-zip'};
const version='0.1.0-preview.20261202.3';
const manifest={sourceSha:sha,version,tarball:'https://example.test/faravan.tar.gz',deb,assets:[mac]};
test('hosted install requires this commit and a package for the actual runner architecture',()=>{
  assert.equal(candidateAsset(manifest,sha,'linux','x64').url,'https://example.test/faravan.deb');
  assert.equal(candidateAsset(manifest,sha,'darwin','arm64'),mac);
  assert.equal(candidateAsset(manifest,sha,'darwin','x64'),mac);
  assert.throws(()=>candidateAsset(manifest,'b'.repeat(40),'linux','x64'),/package source/);
  assert.throws(()=>candidateAsset({...manifest,deb:null},sha,'linux','x64'),/no package/);
  assert.throws(()=>candidateAsset(manifest,sha,'linux','arm64'),/no package/);
  assert.throws(()=>candidateAsset({...manifest,assets:[{...mac,arch:'arm64'}]},sha,'darwin','x64'),/no package/);
});
test('hosted install pins the published version before inspecting or downloading its asset',()=>{
  assert.equal(candidateAsset(manifest,sha,'linux','x64',version).url,'https://example.test/faravan.deb');
  const guarded={...manifest,get deb(){throw Error('asset inspection must follow version verification');}};
  assert.throws(()=>candidateAsset(guarded,sha,'linux','x64','0.1.0-preview.20261202.4'),/package version/);
});
test('installer entry point checks package pins before reaching the download boundary',async t=>{
  const scratch=await mkdtemp(join(tmpdir(),'package-pin-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const installer=new URL('../scripts/bar-hosted-install.mjs',import.meta.url).href;
  const feed='data:text/javascript,'+encodeURIComponent('export const candidateURL="https://example.test/update.json";'+
    'export const manifestCommit=m=>m.sourceSha;export const readManifest=async()=>('+JSON.stringify(manifest)+');');
  for(const [source,expectedVersion,expected] of [
    ['b'.repeat(40),version,/package source/],[sha,'0.1.0-preview.20261202.4',/package version/],
    [sha,version,/SYNTHETIC_DOWNLOAD_BOUNDARY/],
  ]) {
    const code=`import {registerHooks} from 'node:module';
      registerHooks({resolve(s,c,next){return s==='./bar-feed.mjs'&&c.parentURL===${JSON.stringify(installer)}
        ?{url:${JSON.stringify(feed)},shortCircuit:true}:next(s,c);}});
      globalThis.fetch=()=>{throw Error('SYNTHETIC_DOWNLOAD_BOUNDARY');};
      const {main}=await import(${JSON.stringify(installer)});
      try {await main(${JSON.stringify([scratch,source,expectedVersion])});}catch(e){console.log(e.message);}`;
    const result=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);assert.match(result.stdout,expected);
  }
});

test('qualification workflow validates separate package pins before running the pinned harness',()=>{
  const read=name=>parse(readFileSync(new URL('../.github/workflows/'+name,import.meta.url),'utf8'));
  const install=read('bar-install.yml'),borrow=read('bar-join-borrow.yml');
  const steps=install.jobs.install.steps;
  const validation=steps.find(step=>step.name==='Validate qualification pins');
  assert.ok(validation,'the trusted workflow validates inputs before checkout');
  assert.ok(steps.indexOf(validation)<steps.findIndex(step=>step.uses?.startsWith('actions/checkout@')));
  assert.equal(steps.find(step=>step.uses?.startsWith('actions/checkout@')).with.ref,'${{ github.sha }}');
  const checked=steps.find(step=>step.name==='Verify harness revision');
  assert.ok(checked.run.includes('git rev-parse HEAD'));
  const installation=steps.find(step=>step.name==='Verify candidate, install package, read Home');
  assert.equal(installation.env.CANDIDATE_SHA,'${{ inputs.package-sha || github.sha }}');
  assert.equal(installation.env.PACKAGE_VERSION,"${{ inputs.package-version || '' }}");
  assert.ok(installation.run.endsWith('"$CANDIDATE_SHA" "$PACKAGE_VERSION"'));
  for(const input of ['package-sha','package-version']) {
    assert.equal(borrow.on.workflow_dispatch.inputs[input].required,false);
    assert.equal(borrow.on.workflow_dispatch.inputs[input].default,'');
    assert.equal(install.on.workflow_call.inputs[input].type,'string');
    assert.equal(borrow.jobs.borrow.with[input],'${{ inputs.'+input+" || '' }}");
  }
  for(const [packageSha,packageVersion,ok] of [
    ['','',true],[sha,version,true],['branch:main',version,false],
    ['',version,false],[sha,'',false],[sha,'literal-$(exit 91)',true],
  ]) {
    const result=spawnSync('bash',['-eu','-o','pipefail','-c',validation.run],{encoding:'utf8',
      env:{...process.env,HARNESS_SHA:sha,REQUESTED_PACKAGE_SHA:packageSha,REQUESTED_PACKAGE_VERSION:packageVersion}});
    assert.equal(result.status===0,ok,'package pin validation: '+JSON.stringify([packageSha,packageVersion]));
  }
});
test('hosted install refuses corrupted or incomplete package downloads before installation',()=>{
  verifyDownload(bytes,deb);
  assert.throws(()=>verifyDownload(Buffer.alloc(bytes.length),deb),/package hash/);
  assert.throws(()=>verifyDownload(bytes.subarray(1),deb),/package size/);
});

test('the integration branch triggers both hosted entry points on the Linux and macOS matrix',()=>{
  const read=name=>readFileSync(new URL('../.github/workflows/'+name,import.meta.url),'utf8');
  const install=read('bar-install.yml');
  const borrow=read('bar-join-borrow.yml');
  for (const [name,workflow] of [['install',install],['join and borrow',borrow]]) {
    const triggers=workflow.match(/^on:\n((?:[ ]+[^\n]*\n)+)/m)?.[1]??'';
    assert.match(triggers,/^  push:\n    branches: \[ff\/t1-integ-1127, 'bar-hosted-\*'\]$/m,name);
  }
  assert.match(install,/^  workflow_call:$/m);
  assert.match(install,/^          - platform: Linux\n            runner: ubuntu-latest$/m);
  assert.match(install,/^          - platform: macOS\n            runner: macos-latest$/m);
  assert.match(install,/^    runs-on: \$\{\{ inputs\.join-borrow && matrix\.platform == 'macOS' && 'macos-15-intel' \|\| matrix\.runner \}\}$/m);
  assert.match(borrow,/^    uses: \.\/\.github\/workflows\/bar-install\.yml\n    with:\n      join-borrow: true$/m);
});
