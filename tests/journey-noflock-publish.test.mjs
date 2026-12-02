import './helpers/no-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('no-flock release publication never exposes a prunable half-created run', async () => {
  const home = await mkdtemp(join(tmpdir(), 'journey-publish-'));
  try {
    const source = await readFile(new URL('../packaging/journey/new-user-journey.sh', import.meta.url), 'utf8');
    const begin = source.indexOf('STAMP=');
    const end = source.indexOf('export JOURNEY_RUN=', begin);
    assert.ok(begin >= 0 && end > begin);
    const prefix = source.slice(begin, end);
    const root = join(home, '.tmp', 'faravan-journey');
    await mkdir(join(root, 'run-99990101T000000Z-1'), {recursive: true});
    const seen = join(home, 'seen');
    const shell = [
      'set -Eeuo pipefail',
      'command() { if [[ "$1" == -v && "$2" == flock ]]; then return 1; fi; builtin command "$@"; }',
      'observe() { if [[ -f "$RUN/.active" ]]; then echo active >"$SEEN"; else echo missing >"$SEEN"; fi; }',
      'mkdir() { command mkdir "$@"; if [[ "${!#}" == "$RUN" ]]; then observe; fi; }',
      'node() { command node "$@"; if [[ "$1" == -e && "${!#}" == "$RUN" ]]; then observe; fi; }',
      prefix,
      // The old process could have been pruned immediately after mkdir; the
      // new process is observed immediately after rename, before setup starts.
      'test -f "$RUN/.active"',
      'printf "%s" "$RUN"',
    ].join('\n');
    const run = execFileSync('bash', ['-c', shell], {encoding: 'utf8', env: {...process.env, HOME: home, SEEN: seen}});
    assert.equal((await readFile(seen, 'utf8')).trim(), 'active');
    // This prefix deliberately exits before the actual cleanup function is installed.
    await readFile(join(run, '.done'), 'utf8');
  } finally { await rm(home, {recursive: true, force: true}); }
});
