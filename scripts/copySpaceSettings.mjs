/**
 * Puts the settings the site's copy needs on the clipboard, one at a time, for pasting into the
 * second server's "Variables and secrets" page. Values are never printed or sent anywhere.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import dotenv from 'dotenv';

const PAGE = 'https://huggingface.co/spaces/mohamedKhaled0551/hpservices-backend/settings';
const READY = 'https://mohamedkhaled0551-hpservices-backend.hf.space/api/site-ready';
const NAMES = [
  'FIREBASE_PROJECT_ID',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'VITE_GOOGLE_DRIVE_CLIENT_ID',
  'VITE_GOOGLE_DRIVE_CLIENT_SECRET',
  'VITE_GOOGLE_DRIVE_REFRESH_TOKEN',
];

const env = dotenv.parse(readFileSync(new URL('../.env.local', import.meta.url)));
const absent = NAMES.filter((name) => !env[name]);
if (absent.length) {
  console.error('Missing in .env.local:', absent.join(', '));
  process.exit(1);
}
if (process.argv.includes('--check')) {
  console.log(`All ${NAMES.length} settings are here.`);
  process.exit(0);
}

const copy = (text) => {
  const { status } = spawnSync('clip', { input: text });
  if (status !== 0) throw new Error('The clipboard did not take the text');
};
const io = createInterface({ input: process.stdin, output: process.stdout });
spawnSync('cmd', ['/c', 'start', '', PAGE]);
console.log('\nThe settings page is open. Under "Variables and secrets" press "New secret" for each one.\n');
for (const [i, name] of NAMES.entries()) {
  copy(name);
  await io.question(`${i + 1}/${NAMES.length}  Paste into Name:  ${name}   then press Enter here `);
  copy(env[name]);
  await io.question(`${i + 1}/${NAMES.length}  Paste into Value (hidden), press Save, then press Enter here `);
}
copy(' ');
io.close();
console.log(`\nDone. After about two minutes this page should say "missing": []\n${READY}`);
