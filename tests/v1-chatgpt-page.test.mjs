import test from 'node:test';
import assert from 'node:assert/strict';
import {chatgptPage} from '../lib/v1/chatgpt-page.mjs';

test('approval metadata has display limits and preserves the repository and mode', () => {
  const details = {title:'Exact title', prompt:'Exact prompt', input:{repo:{path:'/fixture/folder'}, mode:'sometimes'},
    tags:Array.from({length:40}, (_, i) => 'tag-' + i),
    note:'x'.repeat(25_000) + 'hidden-tail',
    ...Object.fromEntries(Array.from({length:200}, (_, i) => ['field-' + i, 'value-' + i])),
    apiToken:'fixture-secret'};
  const html = chatgptPage({action:{id:'fixture', label:'run a job', what:'Run a job', status:'waiting', details}});
  const metadata = html.slice(html.indexOf('Other details'), html.indexOf('Technical details'));
  const technical = html.slice(html.indexOf('Technical details'));
  assert.match(html, /Exact title/);
  assert.match(html, /Exact prompt/);
  assert.match(metadata, /\/fixture\/folder/);
  assert.match(metadata, /sometimes/);
  assert.match(metadata, /tag-19/);
  assert.doesNotMatch(metadata, /tag-20|hidden-tail|value-199/);
  assert.match(metadata, /20 items omitted/);
  assert.match(metadata, /154 fields omitted/);
  assert.ok((metadata.match(/<dt>/g) ?? []).length <= 50);
  const debugText = technical.match(/<pre>([\s\S]+)<\/pre>/)[1].replaceAll('&quot;', '"');
  assert.equal(debugText.split('… (')[0].length, 16_384);
  assert.match(debugText, /characters omitted\)$/);
  assert.doesNotMatch(html, /fixture-secret/);
});
