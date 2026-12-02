/** Local state paths and atomic private JSON writes shared by v1. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { compatEnv } from './compat/env.mjs';
import { channelDataHome } from './channel-identity.mjs';
import {ensureDurableDirectory, syncDirectory} from './durable-directory.mjs';

// New homes go in ~/.faravan. Existing homes are resolved where they are and never moved:
// ~/.sparekin and a preview's ~/.waspflow/federation are candidates too.
// Select by committed state, never by directory existence.
export function configHome() {
  const explicit = compatEnv('HOME');
  if (explicit) return explicit;
  const home = os.homedir();
  const channelHome = channelDataHome({home});
  if (channelHome) return channelHome;
  const candidates = [
    path.join(home, '.sparekin'),
    path.join(home, '.waspflow', 'federation'),
    path.join(home, '.sparekin-friend-preview'),
    path.join(home, '.faravan'),
  ];
  // Only committed device state decides: empty directories and hosted circles
  // must not move a preview user's identity away from the legacy directory.
  const states = candidates.map((dir) => ({ dir, state: committedDeviceState(dir) }));
  const populated = states.filter(({ state }) => state?.circles.length);
  if (populated.length > 1) {
    throw new Error(`conflicting committed device state at ${populated[0].dir} and ${populated[1].dir}; set FARAVAN_HOME explicitly to choose a device home. Both directories were left unchanged.`);
  }
  if (populated.length === 1) return populated[0].dir;
  // A valid but empty state must not shadow a legacy home: candidate order is priority.
  const empty = states.find(({ state }) => state);
  if (empty) return empty.dir;
  // Nothing is committed. An existing ~/.sparekin keeps its place, because it may hold a
  // device key that has not been committed yet; a fresh machine gets ~/.faravan.
  return statePathStat(candidates[0]) ? candidates[0] : candidates[3];
}

function statePathStat(file) {
  // ENOENT at the leaf is absence only after every ancestor was checked.
  // In particular, an unavailable symlink target must not select another home.
  const parent = path.dirname(file);
  if (parent !== file) {
    let ancestor = statePathStat(parent);
    if (ancestor?.isSymbolicLink()) {
      // A working ancestor link remains supported. Failure to resolve a known
      // link, including ENOENT, is unknown rather than a missing profile.
      try { ancestor = fs.statSync(parent); }
      catch (error) { error.message = `Unknown device home ancestor ${parent}: ${error.message}`; throw error; }
    }
    if (ancestor && !ancestor.isDirectory()) throw new Error(`Invalid device home ancestor: ${parent}`);
  }
  try { return fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function committedDeviceState(home) {
  const directory = statePathStat(home);
  if (!directory) return null;
  if (!directory.isDirectory()) throw new Error(`Invalid device home: ${home}`);
  const v1 = statePathStat(path.join(home, 'v1'));
  if (!v1) return null;
  if (!v1.isDirectory()) throw new Error(`Invalid device directory at ${home}`);
  const file = path.join(home, 'v1', 'state.json');
  const record = statePathStat(file);
  if (!record) return null;
  if (!record.isFile()) throw new Error(`Invalid committed device state at ${home}`);
  // Once observed, even ENOENT on read is a changed/unknown record, not absence.
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (state?.version !== 1 || !Array.isArray(state.circles))
    throw new Error(`Invalid committed device state at ${home}; refusing home selection`);
  return state;
}

export function saveJsonFile(file, value, { mode = 0o600, base } = {}) {
  const dir = ensureDurableDirectory(path.dirname(file), {base});
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  let fd;
  let ownsTemp = false;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    ownsTemp = true;
    fs.writeFileSync(fd, JSON.stringify(value, null, 2));
    fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
    const completed = fd;
    fd = undefined;
    fs.closeSync(completed);
    fs.renameSync(tmp, file);
    ownsTemp = false;

    // After rename, a directory-sync error means durability is uncertain;
    // rolling back here could overwrite a newer concurrent save.
    syncDirectory(dir);
  } finally {
    try {
      if (fd !== undefined) fs.closeSync(fd);
    } finally {
      if (ownsTemp) fs.unlinkSync(tmp);
    }
  }
}
