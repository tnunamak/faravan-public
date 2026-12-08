/**
 * Durable operator-side state and pure reachability choices for
 * `faravan host`. Keeping this separate from the command lets
 * tests prove idempotency without starting a server, a service manager, or a
 * tunnel.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateOrigin } from './protocol/index.mjs';
import { compatEnv } from './compat/env.mjs';
import { channelDataHome } from './channel-identity.mjs';
import { configHome } from './local-state.mjs';

export class SparekinHostError extends Error {
  constructor(message) { super(message); this.name = 'SparekinHostError'; }
}

// An app's circles are hosted from <app home>/coordinator, beside the app's own data. Every entry point (the app, the
// raw `faravan host` command, autostart, the updater and uninstall) resolves the same home: the app home a caller names,
// else configHome() (FARAVAN_HOME, the channel's data folder, or the legacy home that holds this device's state).
// A committed host elsewhere that already serves one of this app's own circles stays in use: a fresh, empty coordinator
// must never take that circle's place. Two committed homes for this app's circles are refused.
// On the stable channel with no explicit home, a committed v1 host in a legacy home (~/.sparekin/coordinator, a
// preview's ~/.waspflow/federation-coordinator, ~/.faravan/coordinator) also stays in use and is never moved; two of
// them are refused. A v0 host is left alone. An explicit FARAVAN_COORDINATOR_HOME always wins.
export function coordinatorHome({appHome} = {}) {
  const explicit = compatEnv('COORDINATOR_HOME');
  if (explicit) return explicit;
  const home = os.homedir();
  const legacy = [
    path.join(home, '.sparekin', 'coordinator'),
    path.join(home, '.waspflow', 'federation-coordinator'),
    path.join(home, '.faravan', 'coordinator'),
  ];
  // The coordinator folders of the legacy app homes configHome() still reads.
  const legacyApp = ['.waspflow/federation', '.sparekin-friend-preview'].map(dir => path.join(home, dir, 'coordinator'));
  const defaultHome = appHome === undefined ? configHome() : null;
  const app = path.resolve(appHome ?? defaultHome);
  const own = path.join(app, 'coordinator');
  const others = [...legacy, ...legacyApp].map(dir => path.resolve(dir)).filter(dir => dir !== own);
  const circles = ownedCircles(app);
  const serving = [own, ...others].filter(dir => hostedCircles(dir).some(id => circles.has(id)));
  if (serving.length > 1) throw conflict(serving[0], serving[1]);
  if (serving.length === 1) return serving[0];
  if (!discoversLegacyHosts(app, defaultHome)) return own;
  const committed = [own, ...others.filter(dir => legacy.map(d => path.resolve(d)).includes(dir))].filter(hostsV1);
  if (committed.length > 1) throw conflict(committed[0], committed[1]);
  return committed[0] ?? own;
}

// Legacy discovery belongs to the default home of a stable install only: never to an explicit home or a channel's
// data folder, which must not take another channel's host. The app passes configHome() itself, so it matches the CLI.
function discoversLegacyHosts(app, defaultHome) {
  if (compatEnv('HOME') || channelDataHome({home: os.homedir()})) return false;
  try { return app === path.resolve(defaultHome ?? configHome()); } catch { return false; }
}

const conflict = (a, b) => Object.assign(new SparekinHostError(`conflicting committed host state at ${a} and ${b}; set FARAVAN_COORDINATOR_HOME explicitly to choose a host. Both directories were left unchanged.`), {code:'host_home_conflict'});

// The circles this app's device owns, from its committed state. Unreadable state owns none, so it adopts nothing.
function ownedCircles(app) {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(app, 'v1', 'state.json'), 'utf8'));
    return new Set((state?.circles ?? []).filter(c => c?.owned === true && typeof c.id === 'string').map(c => c.id));
  } catch { return new Set(); }
}

function hostedCircles(home) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(home, 'host.json'), 'utf8'));
    if (config?.protocol_version !== 1) return [];
    return [config.circle_id, ...(Array.isArray(config.circle_ids) ? config.circle_ids : [])].filter(id => typeof id === 'string');
  } catch { return []; }
}

function hostsV1(home) {
  try { return JSON.parse(fs.readFileSync(path.join(home, 'host.json'), 'utf8')).protocol_version === 1; }
  catch { return false; }
}

export function hostPaths(home = coordinatorHome()) {
  return {
    home,
    config: path.join(home, 'host.json'),
    status: path.join(home, 'status.json'),
    data: path.join(home, 'tasks'),
  };
}

/** Older host records for an operator's existing HTTPS address have no owned route data. */
export function externalHostOrigin(reachability) {
  return reachability?.kind==='url' && typeof reachability.publicUrl==='string' &&
    Object.keys(reachability).every(key=>['kind','publicUrl'].includes(key)) ? reachability.publicUrl : null;
}

/** A legacy loopback listener has no provider resources and cannot change address. */
export function legacyLoopbackOrigin({reachability, port, v1_origin}) {
  const origin = externalHostOrigin(reachability);
  return origin === 'http://127.0.0.1:'+port && (!v1_origin || v1_origin===origin) ? origin : null;
}

export function resolveLanUrl({ port, networkInterfaces = os.networkInterfaces() }) {
  for (const addresses of Object.values(networkInterfaces)) {
    for (const address of addresses || []) {
      if(address.family!=='IPv4'||address.internal)continue;
      const [a,b]=address.address.split('.').map(Number);
      const localAddress=address.address==='127.0.0.1'||a===10||a===172&&b>=16&&b<=31||a===192&&b===168||a===169&&b===254;
      if (localAddress) {
        const url = `https://${address.address}:${port}`;
        const origin = URL.parse(url)?.origin;
        // Only accept the normalization of HTTPS's default port, not a malformed address or port.
        if (origin && (url === origin || url === origin+':443') && validateOrigin(origin, { lanMode:true }).ok) return origin;
      }
    }
  }
  throw new SparekinHostError('could not find a local-network IPv4 address; choose another reach requirement');
}

/**
 * The address the coordinator listens on. LAN mode binds the one private
 * address the invite names (never all interfaces, which would also expose the
 * queue on public, VPN or Docker-bridge interfaces); otherwise the explicit
 * host setting, then loopback.
 */
export function coordinatorBindHost({ reachability, envHost } = {}) {
  if (reachability?.kind !== 'lan') return envHost || '127.0.0.1';
  let hostname;
  try { hostname = new URL(reachability.publicUrl).hostname; } catch { hostname = ''; }
  if (!hostname) throw new SparekinHostError('LAN mode needs the chosen local-network address (reachability.publicUrl)');
  return hostname;
}

function readJson(file, label) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
    throw new SparekinHostError(`could not read ${label} at ${file}: ${error.message}`);
  }
}

export function readCoordinatorStatus(config) {
  if (!fs.existsSync(config.status_path)) return null;
  return readJson(config.status_path, 'coordinator status');
}
