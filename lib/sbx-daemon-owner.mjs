// A random owner belongs to one installation in one data profile, never to a shared sbx HOME.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { configHome } from './local-state.mjs';
import {tryLock} from './os-lock.mjs';

export const installRoot = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
export function sbxOwnerFile(home = configHome(), root = installRoot) {
  return path.join(home, `sbx-daemon-owner-${createHash('sha256').update(root).digest('hex')}.json`);
}
export function readSbxOwner(home, root) {
  try {
    const owner = JSON.parse(fs.readFileSync(sbxOwnerFile(home, root), 'utf8'));
    return /^[0-9a-f]{64}$/.test(owner.id) && path.isAbsolute(owner.executable) &&
      (owner.previousInstall === undefined || typeof owner.previousInstall === 'string' && path.isAbsolute(owner.previousInstall)) ? owner : null;
  } catch { return null; }
}
export function resolveSbxExecutable(binary, env) {
  const candidates = binary.includes('/') ? [path.resolve(binary)] : String(env.PATH || '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir, binary));
  const executable = candidates.find(candidate => { try { fs.accessSync(candidate, fs.constants.X_OK); return fs.statSync(candidate).isFile(); } catch { return false; } });
  if (!executable) throw new Error('The sandbox executable could not be resolved.');
  return fs.realpathSync(executable);
}

function writeOwner(owner, { create = false } = {}) {
  const file = sbxOwnerFile();
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const temporary = file + '.' + randomBytes(16).toString('hex') + '.tmp';
  let published = true;
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({id:owner.id, executable:owner.executable,
      ...(owner.previousInstall ? {previousInstall:owner.previousInstall} : {})}) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    // First publication must not overwrite the identity another process just created.
    if (create) {
      try { fs.linkSync(temporary, file); } catch (error) { if (error.code !== 'EEXIST') throw error; published = false; }
    } else fs.renameSync(temporary, file);
    const dir = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  } finally { fs.rmSync(temporary, {force:true}); }
  return published;
}

// Every pathname writer holds this lock across its reads and publication.
// Exclusive linking additionally refuses an identity already established
// before repair acquired the lock.
function withOwnerPublication(fn) {
  const lock=tryLock(sbxOwnerFile()+'.publication.lock');
  if(!lock)throw Object.assign(new Error('Sandbox ownership publication is busy.'),{code:'owner_publication_busy'});
  try {
    if(!lock.held())throw new Error('Sandbox ownership publication lock was lost.');
    return fn();
  } finally {lock.release();}
}

export function ensureSbxOwner(binary, env, { refreshExecutable = false, retirePreviousInstall = false } = {}) {
  return withOwnerPublication(()=>{
    if (!fs.existsSync(sbxOwnerFile())) {
      writeOwner({id:randomBytes(32).toString('hex'), executable:resolveSbxExecutable(binary, env)}, {create:true});
    }
    let owner = readSbxOwner();
    if (!owner) throw new Error('The sandbox service ownership record is unreadable.');
    if (refreshExecutable) {
      const executable = resolveSbxExecutable(binary, env);
      if (owner.executable !== executable) {
        owner = {...owner, executable};
        writeOwner(owner);
      }
    }
    if (retirePreviousInstall && owner.previousInstall !== undefined) {
      owner = {id:owner.id, executable:owner.executable};
      writeOwner(owner);
    }
    return owner;
  });
}

export function sbxUnitBelongsToOwner(unit, owner) {
  return Boolean(owner && new RegExp('^faravan-sbxd-[0-9a-f]{12}-' + owner.id + '[.]service$').test(unit));
}

// The package hook uses the same home selection and JSON parser as the runtime,
// even when the app is down. Optional paths let fixtures exercise that boundary.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--id') {
  const owner = readSbxOwner(process.argv[3] || undefined, process.argv[4]);
  if (owner) process.stdout.write(owner.id + '\n');
  else process.exitCode = 1;
}

export function restoreSbxOwner(owner) {
  if (!/^[0-9a-f]{64}$/.test(owner.id) || !path.isAbsolute(owner.executable) ||
      owner.previousInstall !== undefined && (typeof owner.previousInstall !== 'string' || !path.isAbsolute(owner.previousInstall))) throw new Error('Invalid sandbox ownership evidence.');
  try {
    return withOwnerPublication(()=>{
      quarantineUnreadableOwner();
      return Object.freeze({kind:writeOwner(owner, {create:true}) ? 'published' : 'conflict'});
    });
  } catch(error) {
    if(error.code==='owner_publication_busy')return Object.freeze({kind:'conflict'});
    throw error;
  }
}

// The caller must first prove that no live unit can still own this record.
export function quarantineUnreadableSbxOwner() {
  return withOwnerPublication(quarantineUnreadableOwner);
}
function quarantineUnreadableOwner() {
  if (readSbxOwner() || !fs.existsSync(sbxOwnerFile())) return;
  fs.renameSync(sbxOwnerFile(), sbxOwnerFile() + '.bad-' + Date.now() + '-' + randomBytes(8).toString('hex'));
}
