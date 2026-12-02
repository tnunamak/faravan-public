import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMacAutostart, launchAgentPlist } from '../lib/v1/autostart.mjs';

test('turning off launch at login persists even when the saved plist is formatted', async t => {
  const userHome = await mkdtemp(join(tmpdir(), 'faravan-autostart-'));
  t.after(() => rm(userHome, {recursive: true, force: true}));
  const launcher = join(userHome, 'launcher');
  const label = 'com.sparekin.agent';
  await writeFile(launcher, '', {mode: 0o700});
  const directory = join(userHome, 'Library', 'LaunchAgents');
  await mkdir(directory, {recursive: true});
  await writeFile(join(directory, label + '.plist'), launchAgentPlist(launcher, label).replace('</dict></plist>', '</dict>\n</plist>'));
  const calls = [];
  const agent = createMacAutostart({platform: 'darwin', userHome, uid: 501, launcher, environment: {},
    channel: {launchAgentLabel: label}, run: async (...args) => { calls.push(args); return {code: 0}; }});
  assert.equal((await agent.status()).enabled, true);
  assert.equal((await agent.setEnabled(false)).enabled, false);
  assert.equal((await agent.status()).enabled, false);
  assert.deepEqual(calls, [['launchctl', ['disable', 'gui/501/' + label]]]);
});
