import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Minimal .env loader (no dependency): KEY=value lines, existing env wins.
try {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env file */ }

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

export const PORT = Number(process.env.PORT || 3100);
export const RELAY_ENABLED = (process.env.RELAY || 'on') !== 'off';

let password = process.env.ADMIN_PASSWORD;
if (!password || password.startsWith('change-me')) {
  password = crypto.randomBytes(9).toString('base64url');
  console.log(`\n[auth] ADMIN_PASSWORD is not set. Temporary password for this run: ${password}\n`);
}
export const ADMIN_PASSWORD = password;

// Cookie-signing secret, persisted so logins survive restarts.
const secretFile = path.join(DATA_DIR, '.secret');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
export const SECRET = fs.readFileSync(secretFile, 'utf8').trim();
