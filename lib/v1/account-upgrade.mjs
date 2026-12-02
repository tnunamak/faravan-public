import fs from 'node:fs';
import { join } from 'node:path';

// An install from before the account store keeps its agent accounts in lending-accounts.json, with the sign-in held by the
// agent's own command-line login. The account store never reads that login (it would have to rotate the user's own refresh
// token). So each such account is carried over by name only, as signed out: the history key and label survive, and the
// person signs in once to lend again. Idempotent; lending-accounts.json is left exactly as it was.
export async function adoptLegacyAccounts({ directory, store }) {
  // Carry over once. Without this, removing a carried account would bring it back at the next start.
  const done = join(directory, 'lending-accounts.adopted');
  if (fs.existsSync(done)) return [];
  let legacy;
  try { legacy = JSON.parse(fs.readFileSync(join(directory, 'lending-accounts.json'), 'utf8')); } catch { return []; }
  const rows = Array.isArray(legacy?.accounts) ? legacy.accounts : [];
  const adopted = [];
  await store.transaction(state => {
    for (const row of rows) {
      if (!row || row.enabled === false || !['claude', 'codex'].includes(row.provider)) continue;
      if (typeof row.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(row.id)) continue;
      const known = Object.values(state.records).some(r => r.id === row.id);
      if (known) continue;
      state.records[row.id] = { schemaVersion: 1, id: row.id, providerId: row.provider,
        label: typeof row.label === 'string' && row.label ? row.label : row.provider,
        authState: 'signed_out', generation: 0, expiresAtMs: null, enabled: true, modelOrder: [],
        migratedFrom: 'lending-accounts', refreshIntent: null };
      adopted.push(row.id);
    }
  });
  fs.writeFileSync(done, JSON.stringify({adopted, at: new Date().toISOString()}), {mode: 0o600});
  return adopted;
}
