import './helpers/no-browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {installedAppDataHome} from '../packaging/journey/install-layout.mjs';

// The public build's installer keeps app data in ~/.local/share/Faravan and says so in ~/.local/channel. The journey
// read and wrote ~/.faravan instead, so its own app started in an empty home and the install profile check failed.
function homeWithMarker(t, marker) {
  const home = fs.mkdtempSync(join(os.tmpdir(), 'journey-data-home-'));
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  fs.mkdirSync(join(home, '.local'), {recursive: true});
  fs.writeFileSync(join(home, '.local', 'channel'), marker(home));
  return home;
}

test('the journey keeps app data where the installer put it', t => {
  const home = homeWithMarker(t, h => `channel=faravan\ndata_home=${h}/.local/share/Faravan\n`);
  assert.equal(installedAppDataHome({}, home), join(home, '.local', 'share', 'Faravan'));
});

test('a stable install that names ~/.faravan keeps ~/.faravan', t => {
  const home = homeWithMarker(t, h => `channel=faravan\ndata_home=${h}/.faravan\n`);
  assert.equal(installedAppDataHome({}, home), join(home, '.faravan'));
});

test('an install marker without a data home refuses instead of guessing', t => {
  const home = homeWithMarker(t, () => 'channel=faravan\n');
  assert.throws(() => installedAppDataHome({}, home), /names no data home/);
});
