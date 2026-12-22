import fs from 'node:fs';
import path from 'node:path';

declare global {
  // eslint-disable-next-line no-var
  var __adsLoadedEnvMtime: number | undefined;
}

/**
 * Dynamically loads `.env.local` / `.env` into `process.env` on the Node.js server
 * whenever `.env.local` is created or updated while `next dev` is already running.
 */
export function ensureServerEnvLoaded(): void {
  try {
    const cwd = process.cwd();
    const envLocalPath = path.join(cwd, '.env.local');
    const envPath = path.join(cwd, '.env');

    let latestMtime = 0;
    if (fs.existsSync(envLocalPath)) {
      latestMtime = Math.max(latestMtime, fs.statSync(envLocalPath).mtimeMs);
    }
    if (fs.existsSync(envPath)) {
      latestMtime = Math.max(latestMtime, fs.statSync(envPath).mtimeMs);
    }

    if (latestMtime === 0 || globalThis.__adsLoadedEnvMtime === latestMtime) {
      return;
    }

    // Load .env first, then allow .env.local to override
    for (const filePath of [envPath, envLocalPath]) {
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
        // Unescape \$ sequences (required by Next.js @next/env dotenv-expand for literal $ in passwords)
        value = value.replace(/\\\$/g, '$');
        if (key && key !== 'NODE_ENV') {
          // On Vercel, let variables set in Vercel Project Settings -> Environment Variables override .env.local,
          // except when Vercel still has a stale localhost MYSQL_HOST that cannot work in serverless.
          const currentVal = process.env[key];
          const isStaleServerlessLocalhost =
            key === 'MYSQL_HOST' &&
            (currentVal === '127.0.0.1' || currentVal === 'localhost') &&
            value !== '127.0.0.1' &&
            value !== 'localhost';
          const isTruncatedDollarPassword =
            key === 'MYSQL_PASSWORD' &&
            Boolean(currentVal) &&
            value.length > (currentVal?.length || 0) &&
            value.startsWith(currentVal || '');
          if (
            process.env.VERCEL &&
            currentVal !== undefined &&
            currentVal !== '' &&
            !isStaleServerlessLocalhost &&
            !isTruncatedDollarPassword
          ) {
            continue;
          }
          process.env[key] = value;
        }
      }
    }

    globalThis.__adsLoadedEnvMtime = latestMtime;
  } catch {
    // Ignore fs errors in restricted runtimes
  }
}
