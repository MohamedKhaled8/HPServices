// First full copy of Firestore to the Supabase safety copy, then turns the copy on.
// Costs one Firestore read per entry (about 13,000), so run it right after the daily reset (10:00 Cairo).
// Usage: node scripts/copyFirestoreToSupabase.mjs [folder that holds .env.local]
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { tsImport } from 'tsx/esm/api';

dotenv.config({ path: resolve(process.argv[2] ?? '.', '.env.local'), quiet: true });
const { copyEverything, isLimitUsedUp, siteCopy, siteFirestore } = await tsImport('../api/_siteDatabase.ts', import.meta.url);

if (await isLimitUsedUp()) throw new Error('The daily limit is used up now. Run this after the reset.');
const sb = siteCopy();
const total = await copyEverything(sb, siteFirestore(), console.log);
const { error } = await sb.from('site_state').update({ copied_at: new Date().toISOString() }).eq('only_row', true);
if (error) throw error;
const { data: mode, error: switchError } = await sb.rpc('site_switch', { p_mode: 'firebase', p_reason: 'copy complete' });
if (switchError) throw switchError;
console.log(`Copied ${total} entries. The copy is on (site mode: ${mode}).`);
