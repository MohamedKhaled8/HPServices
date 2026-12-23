import { createClient } from '@supabase/supabase-js';

/**
 * SINGLE Supabase client for the whole app (assignments storage, chatbot training,
 * telemetry backups).
 *
 * One file only — reads from env. The duplicated `src/config/supabase.ts` was removed.
 * The public fallback values below are only a safety net for environments where the
 * VITE_ variables have not been set yet; prefer env vars.
 */
const DEFAULT_SUPABASE_URL = 'https://dwvicjxlgwcdmladabyl.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR3dmljanhsZ3djZG1sYWRhYnlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njk1MzI3OTAsImV4cCI6MjA4NTEwODc5MH0.aBH4ytt9pZRGhtblBmpgUU22dQ0LYDchyIlghLKhnkI';

const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? ({} as Record<string, string | undefined>);
export const SUPABASE_URL = (env.VITE_SUPABASE_URL || '').trim() || DEFAULT_SUPABASE_URL;
export const SUPABASE_KEY = (env.VITE_SUPABASE_ANON_KEY || '').trim() || DEFAULT_SUPABASE_ANON_KEY;

if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) {
  console.warn(
    'Supabase: VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing — falling back to the default Supabase project.'
  );
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

export const ASSIGNMENTS_BUCKET = 'assignments';
