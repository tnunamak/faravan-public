/**
 * Product environment variables under the Faravan name, with the legacy name as a fallback.
 * FARAVAN_<NAME> wins. The old name still works, so existing units, scripts and shells keep running.
 *
 * This is the only source file that spells the legacy prefix. The brand gate allowlists its lines
 * by exact content (scripts/rename/allowlist.json); any other legacy spelling in code fails the gate.
 */
const CURRENT_PREFIX = 'FARAVAN_';
const LEGACY_PREFIX = 'SPAREKIN_';

// An empty value counts as unset, as it did when callers tested process.env.<NAME> for truthiness.
export function compatEnv(name, env = process.env) {
  return env[`${CURRENT_PREFIX}${name}`] || env[`${LEGACY_PREFIX}${name}`] || undefined;
}
