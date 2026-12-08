/** One-time move of the owner's profile into the single product data directory. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {sbxUnitBelongsToOwner} from './sbx-daemon-owner.mjs';
import {fileURLToPath} from 'node:url';
import {durableWrite} from './durable-write.mjs';
import {syncDirectory} from './durable-directory.mjs';
import {selectSbxHome} from './sbx-home.mjs';
import {acquireProcessLockSync, lockHeldBy, profileWriterLockPath} from './v1/lock.mjs';

const markerName = '.faravan-data-moved';
const message = 'Circles from the earlier preview must be created or joined again. Your accounts and settings were kept.';
const stat = file => fs.lstatSync(file, {throwIfNoEntry:false});
function markerAt(home) {
  try { return JSON.parse(fs.readFileSync(path.join(home, markerName), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function saveMarker(home, marker) { durableWrite(path.join(home, markerName), JSON.stringify(marker) + '\n'); }
function syncTree(file) {
  const entry = fs.lstatSync(file);
  if (entry.isDirectory()) {
    for (const name of fs.readdirSync(file)) syncTree(path.join(file, name));
    syncDirectory(file);
  } else if (entry.isFile()) {
    const fd = fs.openSync(file, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
}
// Published sign-ins and their source files; runtime caches and pending writers stay archived.
const sandboxEntry = /^(?:\.docker|\.gh-task-access-[0-9a-f-]{36}|credential-generations|credential-sources|provider-sources|(?:claude|codex|github)-generation\.json|claude-account-.*\.json|usage-account-codex-.*\.json|usage-(?:successor|identity|refresh-staged)-.*\.json(?:\.pending)?)$/;
function preserveDirectoryModes(from, to) {
  const info = fs.lstatSync(from);
  if (!info.isDirectory()) return;
  for (const child of fs.readdirSync(from)) preserveDirectoryModes(path.join(from, child), path.join(to, child));
  fs.chmodSync(to, info.mode & 0o777);
}
const dockerMoveProof = '.faravan-docker-publication';
function dockerPublicationMatches(dir, moveId) {
  if (!stat(dir)?.isDirectory()) return false;
  const proof = path.join(dir, dockerMoveProof);
  return stat(proof)?.isFile() === true && fs.readFileSync(proof, 'utf8') === moveId + '\n';
}
function moveDockerSignIn(from, to, moveId) {
  if (from === to || !stat(from)) return;
  for (const relative of ['.config/com.docker.sandboxes/com.docker.sandboxes-auth', '.config/sbx']) {
    const old = path.join(from, relative), next = path.join(to, relative);
    const parked = old + '.faravan-moving', incoming = next + '.faravan-incoming';
    if (stat(old) && (stat(parked) || stat(next))) throw new Error('Docker sign-in already exists in both places; quit both apps before retrying.');
    if (!stat(old) && !stat(parked)) {
      if (dockerPublicationMatches(next, moveId)) {
        fs.rmSync(path.join(next, dockerMoveProof)); syncDirectory(next);
      }
      continue;
    }
    if (!(stat(old) ?? stat(parked))?.isDirectory()) throw new Error('Docker sign-in must be a real directory');
    fs.mkdirSync(path.dirname(next), {recursive:true, mode:0o700});
    if (stat(old)) {
      try {
        fs.renameSync(old, next);
        syncDirectory(path.dirname(old)); syncDirectory(path.dirname(next));
        continue;
      } catch (error) { if (error.code !== 'EXDEV') throw error; }
      // Withdraw the source from its live name before copying to a different volume.
      fs.renameSync(old, parked); syncDirectory(path.dirname(old));
    }
    if (!stat(next)) {
      fs.rmSync(incoming, {recursive:true, force:true});
      fs.cpSync(parked, incoming, {recursive:true, preserveTimestamps:true, verbatimSymlinks:true});
      preserveDirectoryModes(parked, incoming);
      durableWrite(path.join(incoming, dockerMoveProof), moveId + '\n');
      syncTree(incoming);
      fs.renameSync(incoming, next); syncDirectory(path.dirname(next));
    }
    if (!dockerPublicationMatches(next, moveId)) {
      throw new Error('Docker sign-in already exists at the destination and does not match this move; both copies were kept.');
    }
    fs.rmSync(parked, {recursive:true, force:true}); syncDirectory(path.dirname(old));
    fs.rmSync(path.join(next, dockerMoveProof)); syncDirectory(next);
  }
}
function copySignIns(from, to) {
  if (from === to || !stat(from)) return;
  fs.mkdirSync(to, {recursive:true, mode:0o700});
  for (const name of fs.readdirSync(from).filter(name => sandboxEntry.test(name))) {
    const target = path.join(to, name);
    fs.cpSync(path.join(from, name), target, {recursive:true, preserveTimestamps:true, verbatimSymlinks:true});
    preserveDirectoryModes(path.join(from, name), target);
    syncTree(target);
  }
  syncDirectory(to);
}
const sandboxOwnerRecord = /^sbx-daemon-owner-[0-9a-f]{64}\.json$/;
const archivesOf = /^earlier-preview-\d{4}-\d{2}-\d{2}$/;
function assertMoveMarker(marker) {
  if (marker.version !== 1 || !archivesOf.test(marker.archiveName) || !Array.isArray(marker.entries) ||
      marker.entries.some(name => typeof name !== 'string' || !name || name === '.' || name === '..' || path.basename(name) !== name)) {
    throw new Error('Invalid profile move marker');
  }
}
const sandboxStopError = cause => new Error('Could not verify that the old Docker Sandboxes service is stopped. Stop it, then start Faravan again. The Docker sign-in was left in place.', {cause});

function stopOldMacSandboxService(home, run = spawnSync) {
  if (typeof home !== 'string' || !path.isAbsolute(home)) throw sandboxStopError();
  const options = {env:{...process.env, HOME:home}, encoding:'utf8', timeout:10000};
  // The same binary the app runs (SPAREKIN_SBX_BIN or sbx on PATH), then the two Homebrew places.
  const binaries = [...new Set([process.env.SPAREKIN_SBX_BIN, 'sbx', '/opt/homebrew/bin/sbx', '/usr/local/bin/sbx'].filter(Boolean))];
  let executable;
  const call = (binary, action) => {
    try { return run(binary, ['daemon', action], options); }
    catch (error) { throw sandboxStopError(error); }
  };
  const read = result => {
    if (result?.status !== 0) throw sandboxStopError(result?.error);
    const lines = String(result.stdout ?? '').split(/\r?\n/u);
    const states = lines.flatMap(line => /^\s*Status:\s*(?:●\s*)?(running|stopped)\s*$/iu.exec(line)?.[1]?.toLowerCase() ?? []);
    if (states.length !== 1) throw sandboxStopError();
    if (states[0] === 'running') {
      const sockets = lines.flatMap(line => /^\s*Socket(?:\s+path)?:\s*(.+?)\s*$/iu.exec(line)?.[1] ?? []);
      const socket = sockets[0];
      const relative = socket && path.isAbsolute(socket) ? path.relative(home, socket) : null;
      if (sockets.length !== 1 || !relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) throw sandboxStopError();
    }
    return states[0];
  };
  let status;
  for (const binary of binaries) {
    status = call(binary, 'status');
    if (status?.error?.code === 'ENOENT') continue;
    executable = binary;
    break;
  }
  // With no sbx client, a dead service may still have a socket entry.
  // Refuse on a live socket or any indeterminate probe.
  if (!executable) {
    const socket = path.join(home, 'Library', 'Application Support', 'com.docker.sandboxes', 'sandboxes', 'sandboxd', 'sandboxd.sock');
    if (!stat(socket)) return;
    const probe = spawnSync(process.execPath, ['-e', `
      const socket = require('node:net').createConnection(process.argv[1]);
      socket.once('connect', () => process.exit(0));
      socket.once('error', error => process.exit(
        ['ECONNREFUSED', 'ENOENT', 'ENOTSOCK'].includes(error.code) ? 3 : 1));
    `, socket], {timeout:3000});
    if (probe.status !== 3) throw sandboxStopError(probe.error);
    return;
  }
  if (read(status) === 'stopped') return;
  const stopped = call(executable, 'stop');
  if (stopped?.status !== 0) throw sandboxStopError(stopped?.error);
  if (read(call(executable, 'status')) !== 'stopped') throw sandboxStopError();
}

// The old profile's owner record keys its user service independently of the new install path.
function stopOldSandboxService(profile, platform, run = spawnSync, inventory = null, archive = null) {
  if (platform !== 'linux' || !stat(profile)?.isDirectory()) return;
  const files = (inventory ?? fs.readdirSync(profile)).filter(name => sandboxOwnerRecord.test(name));
  if (!files.length) return;
  const fail = sandboxStopError;
  const owners = files.map(name => {
    const archived = archive && path.join(archive, name);
    const file = archived && stat(archived) ? archived : path.join(profile, name);
    try {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.uid !== process.getuid()) throw new Error('Unexpected sandbox ownership record');
      const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!/^[0-9a-f]{64}$/.test(owner.id) || !path.isAbsolute(owner.executable)) throw new Error('Invalid sandbox ownership record');
      return owner;
    } catch (error) { throw fail(error); }
  });
  const ctl = args => {
    const result = run('systemctl', ['--user', ...args], {encoding:'utf8', timeout:10000});
    if (result?.status !== 0) throw fail(result?.error);
    return String(result.stdout ?? '').trim();
  };
  const listed = ctl(['list-units', '--all', '--type=service', '--plain', '--no-legend', '--no-pager', 'faravan-sbxd-*.service']);
  for (const name of listed.split('\n').map(line => line.trim().split(/\s+/u)[0])) {
    if (!owners.some(owner => sbxUnitBelongsToOwner(name, owner))) continue;
    const state = () => ctl(['show', '--property=ActiveState', '--value', name]);
    if (!['inactive', 'failed'].includes(state())) ctl(['stop', name]);
    if (!['inactive', 'failed'].includes(state())) throw fail();
  }
}

function finishMove(home, marker) {
  assertMoveMarker(marker);
  if (!marker.dockerMoveId) {
    marker = {...marker, dockerMoveId:randomUUID()};
    saveMarker(home, marker);
  }
  const archive = path.join(home, marker.archiveName);
  fs.mkdirSync(archive, {recursive:true, mode:0o700});
  // Each original top-level entry moves once. A restart never archives the new v1 directory.
  for (const name of marker.entries) {
    const old = path.join(home, name), saved = path.join(archive, name);
    if (!stat(saved)) fs.renameSync(old, saved);
  }
  const copy = relative => {
    const from = path.join(archive, relative);
    if (!stat(from)) return;
    const to = path.join(home, relative);
    fs.mkdirSync(path.dirname(to), {recursive:true, mode:0o700});
    fs.cpSync(from, to, {recursive:true, preserveTimestamps:true, verbatimSymlinks:true});
    preserveDirectoryModes(from, to);
    syncTree(to);
  };
  const keep = /^(?:device\.pem|app-settings\.json|accounts(?:[.-].*)?|account-providers\.json|lending-accounts\.json|.*signin.*|.*credentials.*)$/;
  for (const name of fs.readdirSync(path.join(archive, 'v1'))) if (keep.test(name)) copy(path.join('v1', name));
  for (const name of marker.entries) if (sandboxEntry.test(name)) copy(name);
  // An inside-profile sandbox moved into the archive along with its parent.
  const oldSandbox = marker.oldSandbox?.startsWith(marker.source + path.sep)
    ? path.join(archive, path.relative(marker.source, marker.oldSandbox)) : marker.oldSandbox;
  if (oldSandbox && marker.newSandbox) {
    copySignIns(oldSandbox, marker.newSandbox);
    moveDockerSignIn(oldSandbox, marker.newSandbox, marker.dockerMoveId);
  }
  const stateFile = path.join(archive, 'v1', 'state.json');
  const state = stat(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {version:1};
  durableWrite(path.join(home, 'v1', 'state.json'), JSON.stringify({...state, circles:[], activeCircle:null}));
  syncDirectory(archive);
  syncDirectory(home);
  saveMarker(home, {...marker, phase:'complete', shown:false});
}
function legacySource(destination, {home, platform, env}) {
  const dataBase = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    : env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share');
  const children = base => {
    try { return fs.readdirSync(base); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  };
  const legacy = '.spare' + 'kin';
  const candidates = [
    ...children(dataBase).filter(name => /^Faravan Preview [A-Za-z0-9.-]+$/.test(name)).map(name => path.join(dataBase, name)),
    ...children(home).filter(name => name.startsWith(legacy)).map(name => path.join(home, name)),
    path.join(home, '.faravan'),
  ].filter(source => source !== destination && fs.existsSync(path.join(source, 'v1')));
  const chosen = env.FARAVAN_MOVE_FROM;
  if (chosen && (!path.isAbsolute(chosen) || !candidates.includes(path.resolve(chosen)))) throw new Error('FARAVAN_MOVE_FROM must name one of the old profile folders: ' + candidates.join(', '));
  if (candidates.length > 1 && !chosen) throw new Error('Multiple old profiles found. Set FARAVAN_MOVE_FROM to one old folder: ' + candidates.join(', '));
  return chosen ? path.resolve(chosen) : candidates[0];
}
function move(destination, {home, platform, env, now, sandboxUserHome, runSystemctl}) {
  const previous = markerAt(destination);
  if (previous?.phase === 'complete') return null;
  if (previous) {
    assertMoveMarker(previous);
    if (previous.oldSandbox !== previous.newSandbox) {
      if (platform === 'darwin') {
        const movedInsideHome = previous.oldSandboxStoppedOnDarwin === true &&
          previous.oldSandbox?.startsWith(previous.source + path.sep) && !stat(previous.oldSandbox);
        if (!movedInsideHome) stopOldMacSandboxService(previous.oldSandbox, runSystemctl);
      } else {
        const archive = path.join(destination, previous.archiveName);
        if (stat(archive) && !stat(archive).isDirectory()) throw new Error('Invalid profile move archive');
        stopOldSandboxService(destination, platform, runSystemctl, previous.entries, archive);
      }
    }
    finishMove(destination, previous);
    return destination;
  }
  const source = legacySource(destination, {home, platform, env});
  if (!source) return null;
  if (!stat(source).isDirectory()) throw new Error('Old profile must be a real directory');
  let release;
  try { release = acquireProcessLockSync(profileWriterLockPath(source)); }
  catch (error) { if(error.code === 'lock_busy') throw new Error('Quit the old app, then start Faravan again.', {cause:error}); throw error; }
  try {
  const appFile = path.join(source, 'v1', 'app.json');
  if (stat(appFile)) {
    const app = JSON.parse(fs.readFileSync(appFile, 'utf8'));
    // The old app is running only if it holds its app lock; a saved PID may belong to an unrelated process.
    if (Number.isSafeInteger(app.pid) && app.pid > 0 && lockHeldBy(path.join(source, 'v1', 'app.lock'), app.pid)) throw new Error('Quit the old app, then start Faravan again.');
  }
  if (stat(destination)) {
    const state = path.join(destination, 'v1', 'state.json');
    if (stat(state) && JSON.parse(fs.readFileSync(state, 'utf8')).circles?.length) throw new Error('The new data folder already has circles; data was left unchanged.');
    if (!stat(destination).isDirectory() || fs.readdirSync(destination).length) throw new Error('The new data folder is not empty; data was left unchanged.');
    fs.rmdirSync(destination); // Only an empty launcher-created directory may be replaced.
  }
  fs.mkdirSync(path.dirname(destination), {recursive:true, mode:0o700});
  const sandbox = dataHome => selectSbxHome({home, dataHome, override:env.FARAVAN_SBX_HOME, channelPlatform:platform, channelEnv:env, userHome:sandboxUserHome}).home;
  const marker = {version:1, source, oldSandbox:sandbox(source), newSandbox:sandbox(destination), destination, archiveName:'earlier-preview-' + now().toISOString().slice(0,10), entries:fs.readdirSync(source).filter(name => name !== markerName), phase:'preparing', shown:false};
  if (marker.oldSandbox !== marker.newSandbox) {
    if (platform === 'darwin') {
      stopOldMacSandboxService(marker.oldSandbox, runSystemctl);
      marker.oldSandboxStoppedOnDarwin = true;
    } else stopOldSandboxService(source, platform, runSystemctl);
  }
  saveMarker(source, marker);
  fs.renameSync(source, destination); // EXDEV leaves the source intact; never copy and delete across devices.
  syncDirectory(path.dirname(source));
  syncDirectory(path.dirname(destination));
  finishMove(destination, marker);
  return destination;
  } finally { release(); }
}
// Destinations this process has already checked. The move happens at most once, before any app state exists, so a later
// call has nothing to do. Without this, a fresh install (which never gets a move marker) took the profile-write lock on
// every data-folder lookup, and a lookup made while this same process held that lock waited up to 60 s, blocking it.
const checked = new Set();
export function migrateProductHome(destination, options = {}) {
  // The lock path is canonical (symlinked parents resolved), so every spelling of one folder shares one entry.
  const key = profileWriterLockPath(destination);
  if (checked.has(key)) return null;
  if (markerAt(destination)?.phase === 'complete') { checked.add(key); return null; }
  const moveOptions = {home:os.homedir(), platform:process.platform, env:process.env, now:() => new Date(), ...options};
  const deadline = performance.now() + 60000;
  let release;
  for (;;) {
    try { release = acquireProcessLockSync(key); break; }
    catch (error) {
      if (error.code !== 'lock_busy' || error.reason === 'lock_stale' && !error.retryable || performance.now() >= deadline) throw error;
      if (error.reason !== 'lock_stale' && lockHeldBy(key, process.pid)) {
        // A synchronous wait cannot release our own gate. Only the read-only no-op is safe here; a real move must retry after the caller releases.
        const marker = markerAt(destination);
        if (marker?.phase === 'complete' || (!marker && !legacySource(destination, moveOptions))) return null;
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  let moved;
  try { moved = move(destination, moveOptions); }
  finally { release(); }
  checked.add(key); // only after the move and the release both succeeded
  return moved;
}
export function productMigrationNotice(home) {
  const marker = markerAt(home);
  return marker?.phase === 'complete' && !marker.shown ? {message, archive:path.join(home, marker.archiveName)} : null;
}
export function acknowledgeProductMigration(home) {
  const marker = markerAt(home);
  if (marker?.phase === 'complete' && !marker.shown) saveMarker(home, {...marker, shown:true});
}


// Packaging launchers call this before any app process can initialize the new home.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const destination = process.argv[2];
    if (!destination || !path.isAbsolute(destination)) throw new Error('Expected an absolute product data folder');
    migrateProductHome(destination);
    fs.mkdirSync(destination, {recursive:true, mode:0o700});
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
