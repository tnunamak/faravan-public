import fs from 'node:fs';
import {join, resolve} from 'node:path';
import {installedDataHome} from './evidence.mjs';

export function resolveInstallLayout(env, home) {
  const preview = Boolean(env.SPAREKIN_INSTALL_ROOT);
  const installRoot = preview ? resolve(env.SPAREKIN_INSTALL_ROOT) : join(home, '.local', 'lib', 'sparekin');
  return {
    installRoot,
    nodeBin: preview && env.SPAREKIN_NODE_BIN ? resolve(env.SPAREKIN_NODE_BIN) : join(installRoot, 'runtime/bin/node'),
    channelFile: preview ? join(installRoot, 'channel.json') : join(home, '.local', 'channel'),
    appModule: join(installRoot, 'lib/v1/app.mjs'),
  };
}

// Where the installed app keeps its data: the installer names it in the channel marker (data_home), and a public build
// names ~/.local/share/Faravan, not ~/.faravan. A preview install keeps its data at ~/.faravan.
export function installedAppDataHome(env, home) {
  if (env.SPAREKIN_INSTALL_ROOT) return join(home, '.faravan');
  const {channelFile} = resolveInstallLayout(env, home);
  const dataHome = installedDataHome(fs.readFileSync(channelFile, 'utf8'));
  if (!dataHome) throw new Error('install channel marker names no data home: ' + channelFile);
  return dataHome;
}

export function parsePreviewInstallChannel(text) {
  let marker;
  try { marker = JSON.parse(text); } catch { throw new Error('invalid preview channel JSON'); }
  if (!marker || typeof marker.id !== 'string' || !/^preview-.+/.test(marker.id)) throw new Error('preview channel JSON has no preview channel');
  return marker.id;
}
