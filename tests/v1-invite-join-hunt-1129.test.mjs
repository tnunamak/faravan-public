import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveJoinLink} from '../lib/v1/short-invite.mjs';
test('the deep-link scheme is case-insensitive', async () => {
  const long = 'https://circle.example.invalid/join#invite=fixture';
  for (const scheme of ['FARAVAN', 'SpareKin']) {
    assert.equal(await resolveJoinLink(scheme + '://join?link=' + encodeURIComponent(long)), long);
  }
});
