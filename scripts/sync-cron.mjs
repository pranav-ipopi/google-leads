import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function loadEnvFiles() {
  for (const fileName of ['.env.local', '.env']) {
    const filePath = path.join(projectRoot, fileName);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
}

async function runCronSync() {
  loadEnvFiles();

  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  ).replace(/\/+$/, '');
  const cronSecret = (process.env.CRON_SECRET || '').trim();

  if (cronSecret.length < 16) {
    throw new Error(
      'CRON_SECRET must be configured (>= 16 characters) in .env.local or environment variables.'
    );
  }

  const args = process.argv.slice(2);
  let syncType = 'incremental';
  for (const arg of args) {
    if (arg.startsWith('--type=')) {
      syncType = arg.slice('--type='.length).trim();
    }
  }

  console.log(
    `[sync:worker] Triggering server-side Google Ads sync (type=${syncType}) against ${appUrl}/api/google-ads/sync...`
  );

  const response = await fetch(`${appUrl}/api/google-ads/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cronSecret}`,
    },
    body: JSON.stringify({ syncType }),
  });

  const payload = await response.json();
  if (!response.ok || !payload.success) {
    throw new Error(
      payload?.error?.message || `Sync endpoint returned HTTP ${response.status}`
    );
  }

  console.log(
    `[sync:worker] Completed: ${payload.accountsSynced ?? 1} account(s) synced, ${payload.accountsFailed ?? 0} failed.`
  );
}

runCronSync().catch((err) => {
  console.error('[sync:worker] Error:', err.message || err);
  process.exit(1);
});
