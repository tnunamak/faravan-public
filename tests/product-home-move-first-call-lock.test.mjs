import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

// The app reads its data folder inside its own profile writes. A first check made while this process already holds the lock
// used to wait the full 60 s (a Mac app froze on a job send). It must answer at once.
for (const scenario of ['complete marker', 'no marker or source', 'legacy source']) {
  test('first migration check with its own profile-write lock: ' + scenario, t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'faravan-first-move-'));
    t.after(() => fs.rmSync(home, {recursive:true, force:true}));
    const destination = path.join(home, 'new-profile');
    const marker = path.join(destination, '.faravan-data-moved');
    const source = path.join(home, '.faravan');
    if (scenario === 'complete marker') {
      fs.mkdirSync(destination);
      fs.writeFileSync(marker, JSON.stringify({version:1, phase:'complete', archiveName:'earlier-preview-2026-12-01', entries:[], shown:false}));
    }
    if (scenario === 'legacy source') fs.mkdirSync(path.join(source, 'v1'), {recursive:true});
    const script = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import {migrateProductHome} from ${JSON.stringify(new URL('../lib/product-home-move.mjs', import.meta.url).href)};
      import {acquireProcessLockSync, lockHeldBy, profileWriterLockPath} from ${JSON.stringify(new URL('../lib/v1/lock.mjs', import.meta.url).href)};
      const [home, destination, marker, source, scenario] = process.argv.slice(1);
      const options = {home, env:{}, platform:process.platform, runSystemctl:() => ({status:0})};
      const gate = profileWriterLockPath(destination);
      const release = acquireProcessLockSync(gate);
      try {
        const before = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null;
        if (scenario === 'legacy source') {
          assert.throws(() => migrateProductHome(destination, options), {code:'lock_busy'});
          assert.ok(fs.existsSync(source));
          assert.ok(!fs.existsSync(destination));
        } else {
          assert.equal(migrateProductHome(destination, options), null);
        }
        assert.equal(fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null, before);
        assert.ok(lockHeldBy(gate, process.pid), 'migration must leave the caller lock held');
      } finally { release(); }
      if (scenario === 'legacy source') {
        assert.equal(migrateProductHome(destination, options), destination);
        assert.ok(!fs.existsSync(source));
      }
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, home, destination, marker, source, scenario],
      {encoding:'utf8', timeout:5000});
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
  });
}
