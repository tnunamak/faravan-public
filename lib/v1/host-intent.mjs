// An owner's "host this circle" is durable: hostV1 records host_wanted in host.json once the circle is ready, and only
// the owner's stop clears it. At its next start the app brings that host back, from the same coordinator home.
// The restart is planned here but runs later, in its own process. It carries the stop generation seen here, and
// `faravan host --resume` refuses under the host lock if the owner stopped hosting in between (assertResumable).
import fs from 'node:fs';
import { hostPaths, readCoordinatorStatus } from '../host.mjs';
import { hostProcessExists } from './host.mjs';
import { PREVIOUS_COORDINATOR_OTHER_INSTALL } from './coordinator-owner.mjs';

/**
 * Starts the wanted host when it is not running. Returns {resumed, reason}. A process it cannot identify is left alone.
 * start(['--resume', generation]) receives the arguments for `faravan host`.
 */
export async function resumeWantedHost({coordinatorHome, start, processExists = hostProcessExists}) {
  const paths = hostPaths(coordinatorHome);
  let config;
  try { config = JSON.parse(fs.readFileSync(paths.config, 'utf8')); } catch { return {resumed:false, reason:'not_configured'}; }
  if (config?.protocol_version !== 1 || config.host_wanted !== true || !config.circle_id || !config.reachability)
    return {resumed:false, reason:'not_wanted'};
  let status = null;
  try { status = readCoordinatorStatus(config); } catch { /* a status file mid-write reads as not running */ }
  try { if (processExists(status, {configPath:paths.config})) return {resumed:false, reason:'running'}; }
  catch(error) { return otherInstallResult(error)??{resumed:false, reason:'unknown'}; }
  try { await start(resumeArgs(config)); }
  catch (error) {
    if(error?.code==='host_not_wanted')return {resumed:false,reason:'not_wanted'};
    const named=otherInstallResult(error);
    if(named)return named;
    throw error;
  }
  return {resumed:true, reason:'started'};
}

function otherInstallResult(error) {
  return error?.code===PREVIOUS_COORDINATOR_OTHER_INSTALL
    ? {resumed:false,reason:'other_install',code:error.code,message:error.message,
      olderCoordinator:error.olderCoordinator??null}
    : null;
}

/** UI wording for the named refusal. Never infer ownership or stop the process here. */
export function otherInstallResumeBlocker(result) {
  if(result?.reason!=='other_install'||result.code!==PREVIOUS_COORDINATOR_OTHER_INSTALL)return null;
  return {code:result.code,olderCoordinator:result.olderCoordinator??null,
    message:'The recorded hosting process appears to be running from a different Faravan installation. Check that copy and stop hosting there if it is still active.'};
}

/** The `faravan host` arguments for an automatic restart of the host saved in config. */
export const resumeArgs = config => ['--resume', config?.stop_generation ?? 'initial'];

// Named permanent failures and uncertain ownership require the owner's intervention.
// A generic failed launch may retry within the caller's bound after verified cleanup.
export function retryableHostStart(error) {
  return error?.reason!=='lock_stale'&&error?.cleanup_verified!==false&&[
    'lock_busy','device_busy','coordinator_starting','host_failed','timeout','network_error',
    'EIO','EAGAIN','EBUSY','EMFILE','ENFILE','ETIMEDOUT','ECONNRESET','ECONNREFUSED',
    'EHOSTUNREACH','ENETUNREACH','ENETDOWN','EAI_AGAIN','ENOTFOUND',
  ].includes(error?.code);
}

/**
 * Switch hosting from the older copy to this one, after the person confirms.
 * mode 'wait' (the default) drains: new claims/submissions stop at once, the
 * running-job count is reported, and the replacement starts only after the
 * old listener is verified gone. mode 'now' is the second authenticated
 * request that cuts running jobs off. An older coordinator without the drain
 * secret gives 'unsupported' and starts nothing; the manual path is shown by
 * the caller. Nothing here signals a process by number.
 */
export async function switchToThisCoordinator({coordinatorHome, mode = 'wait', start,
    drain = null, verifyGone = null, signal} = {}) {
  const paths = hostPaths(coordinatorHome);
  let config;
  try { config = JSON.parse(fs.readFileSync(paths.config, 'utf8')); }
  catch { return {outcome:'unsupported', started:false}; }
  if (config?.protocol_version !== 1 || !Number.isInteger(config.port))
    return {outcome:'unsupported', started:false};
  const address = {host:'127.0.0.1', port:config.port};
  const {requestCoordinatorDrain, switchCoordinatorNow, startReplacementAfterDrain} =
    await import('./loopback-security.mjs');
  const gone = verifyGone ?? (async () => {
    const {portAnswers, portListeners} = await import('./port-listeners.mjs');
    const {coordinatorAddresses} = await import('./host.mjs');
    let status = null;
    try { status = readCoordinatorStatus(config); } catch { /* addresses still checked */ }
    const addresses = coordinatorAddresses({config, status});
    if ((await portListeners(config.port)).length) return false;
    return !(await Promise.all(addresses.map(host => portAnswers(config.port, host)))).some(Boolean);
  });
  const startReplacement = async () => start(resumeArgs(config));
  if (mode === 'now') {
    const switched = await (drain?.switchNow
      ? drain.switchNow({home:coordinatorHome, address, verifyGone:gone, signal})
      : switchCoordinatorNow({home:coordinatorHome, address, verifyGone:gone, pollMs:1000,
          signal:signal ?? AbortSignal.timeout(30000)}));
    if (switched.outcome !== 'stepped_down') return {...switched, started:false};
    await startReplacement();
    return {...switched, started:true};
  }
  const drained = await (drain?.request
    ? drain.request({home:coordinatorHome, address})
    : requestCoordinatorDrain({home:coordinatorHome, address}));
  if (!drained.accepted) return {...drained, started:false};
  if ((drained.running_jobs ?? 0) > 0 || drained.unknown_circles) {
    // Draining with jobs still running: report the count and the two choices.
    // The caller keeps `completion` to start this copy once the old one exits.
    const completion = startReplacementAfterDrain({drain:drained, verifyGone:gone,
      start:startReplacement, signal, pollMs:1000});
    return {...drained, started:false, completion};
  }
  const result = await startReplacementAfterDrain({drain:drained, verifyGone:gone,
    start:startReplacement, signal, pollMs:1000});
  return {...drained, outcome:result.started ? 'stepped_down' : drained.outcome,
    started:result.started};
}
