import test from 'node:test';
import assert from 'node:assert/strict';
import { versionAtLeast } from '../lib/v1/versions.mjs';

test('a truncated version suffix remains unknown while real release variants compare by core version', () => {
  for (const broken of ['0.12.0-', '0.12.0+', '0.12.0-rc..1']) {
    assert.equal(versionAtLeast(broken, '0.12.0'), null);
  }
  assert.equal(versionAtLeast('0.12.0-rc.1+build.5', '0.12.0'), true);
  assert.equal(versionAtLeast('0.11.0-rc.1', '0.12.0'), false);
});
