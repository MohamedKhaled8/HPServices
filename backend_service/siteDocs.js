/**
 * Reads one Firestore entry, or the same entry from the Supabase copy while the site is on it
 * (Firestore's daily limit used up). The copy is asked with the caller's own sign-in token, so it
 * returns only what that person may see.
 */
const SUPABASE_URL = 'https://dwvicjxlgwcdmladabyl.supabase.co';
// Public browser key, the same one the site ships with (src/config/supabaseClient.ts).
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR3dmljanhsZ3djZG1sYWRhYnlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njk1MzI3OTAsImV4cCI6MjA4NTEwODc5MH0.aBH4ytt9pZRGhtblBmpgUU22dQ0LYDchyIlghLKhnkI';
const MODE_FRESH_MS = 60_000;
const FIRESTORE_WAIT_MS = 5000;

let onCopy = false;
let modeAt = 0;

async function rpc(fn, args, idToken) {
    const res = await fetch(`${process.env.SUPABASE_URL || SUPABASE_URL}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${idToken || SUPABASE_KEY}` },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) throw new Error(`${fn}: HTTP ${res.status}`);
    return res.json();
}

async function refreshMode() {
    modeAt = Date.now();
    try {
        onCopy = (await rpc('site_mode', {})) === 'supabase';
    } catch {
        onCopy = false;
    }
    return onCopy;
}

async function fromCopy(path, idToken) {
    const answer = await rpc('site_read', { queries: [{ path }] }, idToken);
    onCopy = answer.mode === 'supabase';
    const data = answer.results[0]?.docs?.[0]?.d;
    return { exists: data !== undefined, data: () => data };
}

/** @returns {Promise<{exists: boolean, data: () => any}>} */
async function readSiteDoc(firestore, path, idToken) {
    if (onCopy && Date.now() - modeAt > MODE_FRESH_MS) await refreshMode();
    if (onCopy) return fromCopy(path, idToken);
    let timer;
    const tooSlow = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Firestore did not answer')), FIRESTORE_WAIT_MS);
    });
    const reading = firestore.doc(path).get();
    try {
        return await Promise.race([reading, tooSlow]);
    } catch (err) {
        if (await refreshMode()) return fromCopy(path, idToken);
        // Not the daily limit: give Firestore the time it would have had.
        return reading;
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { readSiteDoc };
