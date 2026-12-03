import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';

const prelude = new URL('./helpers/no-browser.mjs', import.meta.url).href;
for (const failure of [false, true]) {
  test(`test sandbox home is isolated and removed after ${failure ? 'an exception' : 'normal exit'}`, () => {
    const env = {...process.env, FARAVAN_SBX_HOME: '/do-not-use-owner-sign-in'};
    delete env.FEDERATION_TEST_HOME;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      await import(${JSON.stringify(prelude)});
      const home = process.env.FARAVAN_SBX_HOME;
      console.log(JSON.stringify({home, fixture:process.env.FARAVAN_SBX_SHORT_HOME_BASE}));
      if (!home || home === '/do-not-use-owner-sign-in') process.exit(42);
      const {writeFileSync} = await import('node:fs');
      writeFileSync(home + '/test-output', 'disposable fixture');
      ${failure ? "throw Error('expected fixture exception');" : ''}
    `], {env, encoding: 'utf8'});
    const {home, fixture} = JSON.parse(result.stdout.trim());
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    assert.ok(home.startsWith(fixture + '/s'), 'sandbox home stays inside the synthetic test home');
    assert.ok(home.length <= 29, 'the short home fits the sandbox socket limit');
    assert.equal(existsSync(home), false, 'test output and home are removed');
  });
}
