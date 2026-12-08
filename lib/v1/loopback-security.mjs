/** Shared loopback session boundary. Callers bind to 127.0.0.1 and emit no CORS headers. */
import { randomBytes, timingSafeEqual } from 'node:crypto';

export function createSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function isAllowedHost(host) {
  if (typeof host !== 'string' || !host) return false;
  const value = host.toLowerCase();
  return /^(localhost|127\.0\.0\.1)(?::\d+)?$/.test(value) || /^\[::1\](?::\d+)?$/.test(value);
}

/** The session token from a request header only. A token in the query string would reach logs, history and other processes. */
export function requestToken(request) {
  const header = request.headers['x-faravan-session-token'] ?? request.headers['x-sparekin-session-token'];
  return typeof header === 'string' && header ? header : null;
}

/**
 * Every response from the owner listener refuses framing (clickjacking). Wraps writeHead so that static files, API
 * answers and route-specific headers all carry X-Frame-Options and frame-ancestors. An existing CSP gets the directive
 * added to it; a second CSP header is never sent.
 */
export function refuseFraming(response) {
  const writeHead = response.writeHead;
  response.writeHead = function writeHeadRefusingFraming(status, ...rest) {
    const at = rest.findIndex(value => value !== null && typeof value === 'object' && !Array.isArray(value));
    const headers = {...(at >= 0 ? rest[at] : {})};
    const cspName = Object.keys(headers).find(name => name.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy';
    const existing = headers[cspName] ?? response.getHeader('content-security-policy');
    const directives = typeof existing === 'string' && existing.trim()
      ? existing.split(';').map(part => part.trim()).filter(part => part && !/^frame-ancestors(\s|$)/i.test(part))
      : [];
    headers[cspName] = [...directives, "frame-ancestors 'none'"].join('; ');
    headers['X-Frame-Options'] = 'DENY';
    rest.splice(at >= 0 ? at : rest.length, at >= 0 ? 1 : 0, headers);
    return writeHead.call(this, status, ...rest);
  };
  return response;
}

export function tokensMatch(actual, expected) {
  if (typeof actual !== 'string') return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export const LOCAL_SESSION_MAX_AGE_S = 30 * 86400;

/** One named cookie value from a Cookie header; null when absent or sent twice (a planted duplicate). */
export function readCookie(request, name) {
  const cookies = typeof request.headers.cookie === 'string' ? request.headers.cookie.split(';') : [];
  const values = cookies.map(item => item.trim()).filter(item => item.startsWith(name + '='));
  return values.length === 1 ? values[0].slice(name.length + 1) : null;
}

/**
 * Browser sign-in for this computer. Handoff codes stay in memory: bounded, 60 s, consumed once, gone at restart.
 * Each redeemed code becomes its own durable local session (browser-sessions.mjs), so a browser stays signed in
 * across app restarts and can be signed out on its own. The cookie name carries the store's stable instance id,
 * not the port: cookies ignore ports, and a second app home on this computer must not clobber this one.
 */
// Expiry runs on a monotonic clock: a wall-clock jump must neither extend nor cut a 60 s code short.
export function createLocalHandoff({now=()=>performance.now(),sessions}) {
  const codes=new Map(),name='sparekin_local_session_'+sessions.instance;
  return {
    issue() {
      for(const [code,expires] of codes)if(expires<=now())codes.delete(code);
      while(codes.size>=32)codes.delete(codes.keys().next().value);
      const code=createSessionToken();codes.set(code,now()+60000);return code;
    },
    /** A new session secret for a valid code, or null. The code is gone either way. */
    async redeem(code) {
      const expires=codes.get(code);codes.delete(code);
      if(!(typeof expires==='number'&&now()<expires))return null;
      return (await sessions.create({kind:'local',label:'Browser on this computer'})).secret;
    },
    authenticated(request) {
      return sessions.verify(readCookie(request,name),'local')!==null;
    },
    cookie(value) {
      return name+'='+value+'; Path=/; Max-Age='+LOCAL_SESSION_MAX_AGE_S+'; HttpOnly; SameSite=Strict';
    },
    clear(){codes.clear();},
  };
}

/**
 * A private, per-app launch capability. Only the trusted owner-approved call
 * site should receive withHostingLaunchApproval; it is not an approval check.
 */
export function createHostingLaunchApprovals({now=()=>performance.now()}={}) {
  const pending=new Map();
  let closed=false;
  return {
    async withHostingLaunchApproval(tuple,launch) {
      if (!tuple || Object.getPrototypeOf(tuple)!==Object.prototype ||
          Object.keys(tuple).sort().join(',')!=='consentFactsDigest,providerId,usage' ||
          typeof tuple.providerId!=='string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(tuple.providerId) ||
          !['attached','durable'].includes(tuple.usage) ||
          typeof tuple.consentFactsDigest!=='string' ||
          !/^consent-v[0-9]+:[A-Za-z0-9_-]{16,128}$/.test(tuple.consentFactsDigest) ||
          typeof launch!=='function') throw new TypeError('Invalid hosting launch approval');
      if (closed) throw new Error('Hosting launch approvals are closed');
      const began=now();
      for (const [id,entry] of pending) if (entry.expires<=began) pending.delete(id);
      if (pending.size>=32) throw new Error('Too many pending hosting launches');
      const id=createSessionToken();
      pending.set(id,{tuple:Object.freeze({...tuple}),expires:began+60000});
      try {return await launch(id);}
      finally {pending.delete(id);}
    },
    consume(id) {
      if (closed || typeof id!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
      const entry=pending.get(id);
      pending.delete(id);
      return entry && now()<entry.expires ? entry.tuple : null;
    },
    close() {
      closed=true;
      pending.clear();
    },
  };
}

/*
 * Coordinator drain: switching hosting from an older Faravan copy to this one.
 *
 * Authorization is a per-home secret (the local-admin token pattern), never a
 * circle credential: one coordinator serves several circles, so no circle
 * signature may stop the whole process. The coordinator writes a fresh secret
 * at every start to an owner-only file in its own home and removes only its
 * own incarnation's secret at orderly exit. A drain request is accepted only
 * from the direct loopback peer carrying that secret, compared in constant
 * time. Drain stops new claims/submissions at once, reports how many jobs are
 * running, and the coordinator exits by itself as soon as the last running
 * job ends (no fixed wait). A second authenticated "switch now" request cuts
 * running jobs off through the same orderly shutdown.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';

export const DRAIN_SECRET_FILE = 'coordinator-drain-secret';
export const DRAIN_PATH = '/__faravan/coordinator/drain';
export const SWITCH_NOW_PATH = '/__faravan/coordinator/switch-now';
const DRAIN_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const drainSecretPath = home => path.join(home, DRAIN_SECRET_FILE);

// The secret file must be an owner-only, non-symlink regular file. Anything
// else (a symlink, a directory, group/other access, another owner) is unsafe
// and is never read as a secret or written through.
function drainSecretStat(file) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const own = typeof process.getuid !== 'function' || stat.uid === process.getuid();
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || !own) return 'unsafe';
  return stat;
}

/**
 * Write a fresh drain secret for this coordinator incarnation. The caller
 * holds the coordinator's exclusive lifetime lock, so replacing a previous
 * incarnation's file here cannot race another live coordinator for this home.
 * Created exclusively with mode 0600; never logged or put in status output.
 */
export function writeDrainSecret(home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = drainSecretPath(home);
  const existing = drainSecretStat(file);
  if (existing === 'unsafe')
    throw Object.assign(new Error('the coordinator drain secret file is not an owner-only regular file; refusing to use it'),
      { code: 'drain_secret_unsafe' });
  if (existing) fs.unlinkSync(file);
  const secret = randomBytes(32).toString('base64url');
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, secret + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return {
    secret,
    path: file,
    // Orderly exit removes only this incarnation's own secret: if the file
    // now holds a newer coordinator's secret, it is left exactly as it is.
    clear() {
      try {
        if (drainSecretStat(file) === 'unsafe' || !drainSecretStat(file)) return;
        if (fs.readFileSync(file, 'utf8').trim() === secret) fs.unlinkSync(file);
      } catch { /* a secret that cannot be cleared is replaced at next start */ }
    },
  };
}

/** The current drain secret, or null when absent or unsafe. Never throws for absence. */
export function readDrainSecret(home) {
  const file = drainSecretPath(home);
  let stat;
  try { stat = drainSecretStat(file); } catch { return null; }
  if (!stat || stat === 'unsafe') return null;
  try {
    const secret = fs.readFileSync(file, 'utf8').trim();
    return DRAIN_SECRET_PATTERN.test(secret) ? secret : null;
  } catch { return null; }
}

export const drainSecretPresent = home => readDrainSecret(home) !== null;

const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** Only the direct loopback peer counts; forwarded headers are never trusted. */
export const isLoopbackPeer = request => LOOPBACK_PEERS.has(request.socket?.remoteAddress ?? '');

// Hash both sides so the comparison is constant-time regardless of length.
function drainSecretMatches(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = createHash('sha256').update(actual).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Whether a v1 route is new work drain refuses at once: job submissions and
 * claims. Completion, progress, reads and every other route keep flowing so
 * running jobs can finish and report while draining.
 */
export function drainRefusesAdmission(method, route) {
  if (method !== 'POST' || typeof route !== 'string') return false;
  const pathOnly = route.split('?')[0];
  return pathOnly === '/jobs' || pathOnly === '/jobs/claim-next' || pathOnly === '/claim'
    || /^\/jobs\/[0-9a-f]{64}\/claim$/.test(pathOnly)
    || /^\/v1\/circles\/[^/]+\/jobs(\/claim-next|\/[0-9a-f]{64}\/claim)?$/.test(pathOnly);
}

const normalizeRunning = value => {
  const running=typeof value==='number'?value:value?.running;
  const unknown=typeof value==='number'?0:value?.unknown;
  if(!Number.isSafeInteger(running)||running<0||!Number.isSafeInteger(unknown)||unknown<0)
    return {running:null,unknown:1};
  return {running:unknown===0?running:null,unknown};
};

/**
 * The drain endpoint state machine. `shutdown(reason)` runs the coordinator's
 * existing orderly shutdown; `runningJobs()` counts jobs still running across
 * every circle (plus `unknown` for circles whose count cannot be read, which
 * also hold the drain open). The shared `gate` is what claim/submit admission
 * checks, including when a parked claim wakes.
 */
export function createDrainController({ secret, runningJobs, shutdown, pollMs = 1000 }) {
  const gate = { draining: false };
  let timer = null, exited = false;
  const count = () => {
    try { return normalizeRunning(runningJobs()); }
    catch { return {running:null,unknown:1}; }
  };
  const exit = reason => {
    if (exited) return;
    exited = true;
    if (timer) { clearInterval(timer); timer = null; }
    shutdown(reason);
  };
  const check = () => {
    const { running, unknown } = count();
    if (running === 0 && unknown === 0) exit('drain');
  };
  const reply = (response, status, body) => {
    const bytes = Buffer.from(JSON.stringify(body));
    response.writeHead(status, { 'content-type': 'application/json', 'content-length': bytes.length,
      'cache-control': 'no-store' });
    response.end(bytes);
  };
  return {
    gate,
    get draining() { return gate.draining; },
    /** Returns true when this request was a drain request (accepted or refused). */
    async handle(request, response) {
      const pathname = String(request.url ?? '').split('?')[0];
      if (pathname !== DRAIN_PATH && pathname !== SWITCH_NOW_PATH) return false;
      // A circle signature (sparekin-proof) never grants shutdown: only the
      // per-home secret from the direct loopback peer does.
      const forwarded = ['x-forwarded-for','x-forwarded-host','x-forwarded-proto','forwarded','via']
        .some(name => request.headers[name] !== undefined);
      const authorized = request.method === 'POST' && isLoopbackPeer(request) && !forwarded
        && isAllowedHost(request.headers.host ?? '127.0.0.1')
        && drainSecretMatches(request.headers['x-faravan-drain-secret'], secret);
      if (!authorized) { reply(response, 403, { code: 'drain_refused' }); return true; }
      if (pathname === SWITCH_NOW_PATH && !gate.draining) {
        reply(response, 409, { code: 'not_draining' });
        return true;
      }
      // Stop new claims and submissions at once, before answering.
      gate.draining = true;
      const { running, unknown } = count();
      reply(response, 200, { accepted: true,
        state: pathname === SWITCH_NOW_PATH ? 'switching_now' : 'draining',
        running_jobs: running, ...(unknown ? { unknown_circles: unknown, reason:'running_job_count_unavailable' } : {}) });
      if (pathname === SWITCH_NOW_PATH) {
        // Cut running jobs off through the existing orderly shutdown.
        setImmediate(() => exit('switch_now'));
      } else {
        if (!timer) {
          // Exit by itself as soon as the last running job ends; no fixed wait.
          timer = setInterval(check, pollMs);
          timer.unref?.();
        }
        // Recheck on the turn that commits the graceful exit. A failed count
        // after the response still has to hold the drain open.
        if (running === 0 && unknown === 0) setImmediate(check);
      }
      return true;
    },
  };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
function drainRequest({ home, address, pathname, timeoutMs = 10000 }) {
  const secret = readDrainSecret(home);
  if (secret === null) return Promise.resolve({ outcome: 'unsupported', accepted: false });
  if (!address || !LOOPBACK_HOSTS.has(address.host) || !Number.isInteger(address.port))
    return Promise.resolve({ outcome: 'refused', accepted: false });
  return new Promise(resolve => {
    const req = httpRequest({ host: address.host, port: address.port, path: pathname, method: 'POST',
      headers: { 'x-faravan-drain-secret': secret, 'content-length': '0' }, timeout: timeoutMs }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; if (body.length > 65536) req.destroy(); });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch { /* not an acceptance */ }
        if (res.statusCode === 200 && parsed?.accepted === true)
          resolve({ outcome: 'draining', accepted: true, state: parsed.state,
            running_jobs: parsed.running_jobs ?? null,
            ...(parsed.unknown_circles ? { unknown_circles: parsed.unknown_circles } : {}),
            ...(parsed.reason==='running_job_count_unavailable'?{reason:parsed.reason}:{}) });
        else if (res.statusCode === 404) resolve({ outcome: 'unsupported', accepted: false });
        else resolve({ outcome: 'refused', accepted: false, status: res.statusCode });
      });
    });
    // A dropped response is never an acceptance.
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ outcome: 'unreachable', accepted: false }));
    req.end();
  });
}

/**
 * Ask the coordinator at its saved loopback address to drain. Outcomes:
 * 'draining' (authenticated positive acceptance, with the running-job count),
 * 'refused', 'unsupported' (no secret file, or the coordinator answers not
 * found: an older copy that predates the secret), 'unreachable'.
 */
export const requestCoordinatorDrain = ({ home, address, timeoutMs }) =>
  drainRequest({ home, address, pathname: DRAIN_PATH, timeoutMs });

/**
 * The second authenticated request: cut running jobs off now. Reports
 * 'stepped_down' only after positive acceptance AND the old listener is
 * verified gone; otherwise the drain outcome stands and nothing may start.
 */
export async function switchCoordinatorNow({ home, address, verifyGone, timeoutMs, pollMs = 100, signal }) {
  const result = await drainRequest({ home, address, pathname: SWITCH_NOW_PATH, timeoutMs });
  if (!result.accepted) return result;
  const gone = await waitListenerGone({ verifyGone, pollMs, signal });
  return gone ? { ...result, outcome: 'stepped_down' } : { ...result, outcome: 'draining' };
}

export async function waitListenerGone({ verifyGone, pollMs = 100, signal } = {}) {
  if (typeof verifyGone !== 'function') return false;
  while (!signal?.aborted) {
    if (await verifyGone()) return true;
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
  return false;
}

/**
 * Start the replacement only after authenticated positive acceptance and the
 * old process verified gone (its listening port free). A dropped response, a
 * not-found, a refusal, or a still-answering listener never starts anything.
 */
export async function startReplacementAfterDrain({ drain, verifyGone, start, pollMs, signal }) {
  if (!drain?.accepted) return { started: false, outcome: drain?.outcome ?? 'refused' };
  if (!await waitListenerGone({ verifyGone, pollMs, signal }))
    return { started: false, outcome: 'draining', running_jobs: drain.running_jobs ?? null };
  const result = await start();
  return { started: true, outcome: 'stepped_down', result };
}
