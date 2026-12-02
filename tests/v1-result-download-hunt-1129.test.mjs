import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zipDirectory} from '../lib/v1/result-download.mjs';
test('a selected files ZIP cannot succeed with only part of its requested result', async t => {
  const root = await mkdtemp(join(tmpdir(), 'faravan-zip-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'src'));
  await writeFile(join(root,'src','present.txt'),'present');
  assert.ok((await zipDirectory(root,{paths:['src/present.txt']})).length > 22);
  assert.equal((await zipDirectory(root,{paths:[]})).length, 22);
  await assert.rejects(zipDirectory(root,{paths:['src/present.txt','src/missing.txt']}), {code:'result_missing_path'});
  // A selected folder still downloads, as it did before the missing-file check.
  assert.ok((await zipDirectory(root,{paths:['src']})).length > 22);
  assert.ok((await zipDirectory(root,{paths:['src/']})).length > 22);
});
const members = zip => { const names=[]; for (let i=0; i<zip.length-4; i++) if (zip.readUInt32LE(i)===0x02014b50) { const n=zip.readUInt16LE(i+28); names.push(zip.subarray(i+46,i+46+n).toString()); i+=45+n; } return names.sort(); };
test('a selected folder downloads the files inside it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'faravan-zip-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'src','deep'),{recursive:true});
  await writeFile(join(root,'src','present.txt'),'present');
  await writeFile(join(root,'src','deep','more.txt'),'more');
  await writeFile(join(root,'other.txt'),'other');
  for (const pick of ['src','src/']) assert.deepEqual(members(await zipDirectory(root,{paths:[pick]})), ['src/','src/deep/','src/deep/more.txt','src/present.txt']);
  assert.deepEqual(members(await zipDirectory(root,{paths:['src/deep/more.txt']})), ['src/','src/deep/','src/deep/more.txt']);
});
