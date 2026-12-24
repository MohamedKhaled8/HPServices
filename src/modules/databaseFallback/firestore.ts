/**
 * What `import ... from 'firebase/firestore'` gives in the site (see the alias in vite.config.ts):
 * the same Firestore functions, able to continue on the Supabase copy when the daily limit is used up.
 */
import * as native from '@firebase/firestore';
import { getApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { SUPABASE_KEY, SUPABASE_URL } from '../../config/supabaseClient';
import { createGate } from './gate';
import { RpcError, SiteDatabase, type SiteMode } from './siteDatabase';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function userToken(): Promise<string | null> {
  const auth = getAuth(getApp());
  await auth.authStateReady();
  return (await auth.currentUser?.getIdToken()) ?? null;
}

const site = new SiteDatabase({
  rpc: async (fn, args, background = false) => {
    const body = JSON.stringify(args);
    const token = fn === 'site_mode' ? null : await userToken();
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${token ?? SUPABASE_KEY}` },
      body,
      // Lets a background copy finish when the page is closed; browsers allow this up to 64 KB.
      keepalive: background && body.length < 20_000,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const error = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new RpcError(res.status, error?.message ?? `HTTP ${res.status}`);
    }
    return res.json();
  },
  server: async (action) => {
    const res = await fetch(`/api/siteDatabase?action=${action}`, { method: 'POST', signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()) as { mode: SiteMode }).mode;
  },
  probe: () => {
    const db = native.getFirestore(getApp());
    return native.runTransaction(db, (tx) => tx.get(native.doc(db, 'metadata', 'requests_search')), { maxAttempts: 1 });
  },
  storage: typeof localStorage === 'undefined' ? null : localStorage,
  online: () => navigator.onLine,
  newId: () => crypto.randomUUID(),
  wait,
});

// Firestore keeps retrying while its limit is used up; it is paused until the site is back on it.
const pauseFirestore = (mode: SiteMode) => {
  const db = native.getFirestore(getApp());
  void (mode === 'supabase' ? native.disableNetwork(db) : native.enableNetwork(db));
};
site.onChange(pauseFirestore);

let lastRefresh = Date.now();
void site.refresh().then(() => {
  // This page opened while the site was already on the copy, so nothing "changed" to pause Firestore.
  if (site.onCopy) pauseFirestore('supabase');
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || Date.now() - lastRefresh < 60_000) return;
  lastRefresh = Date.now();
  void site.refresh();
});

// A page left open for hours also learns when the copy becomes ready.
setInterval(() => {
  if (document.visibilityState === 'visible') void site.refresh();
}, 5 * 60_000);

const gate = createGate(native, site, { visible: () => document.visibilityState === 'visible', wait });

export * from '@firebase/firestore';
export const getDoc = gate.getDoc as typeof native.getDoc;
export const getDocs = gate.getDocs as unknown as typeof native.getDocs;
export const getCountFromServer = gate.getCountFromServer as unknown as typeof native.getCountFromServer;
/** Not part of Firestore: a whole collection for almost no reads. Import it from this file. */
export const getWholeList = gate.getWholeList;
export const onSnapshot = gate.onSnapshot as unknown as typeof native.onSnapshot;
export const setDoc = gate.setDoc as unknown as typeof native.setDoc;
export const updateDoc = gate.updateDoc as unknown as typeof native.updateDoc;
export const deleteDoc = gate.deleteDoc as typeof native.deleteDoc;
export const addDoc = gate.addDoc as unknown as typeof native.addDoc;
export const writeBatch = gate.writeBatch as unknown as typeof native.writeBatch;
export const runTransaction = gate.runTransaction as typeof native.runTransaction;
export const where = gate.where as typeof native.where;
export const or = gate.or as typeof native.or;
export const and = gate.and as typeof native.and;
export const orderBy = gate.orderBy as typeof native.orderBy;
export const limit = gate.limit as typeof native.limit;
export const startAfter = gate.startAfter as typeof native.startAfter;
export const query = gate.query as unknown as typeof native.query;
export const documentId = gate.documentId;
export const serverTimestamp = gate.serverTimestamp;
export const increment = gate.increment;
export const arrayUnion = gate.arrayUnion;
export const arrayRemove = gate.arrayRemove;
export const deleteField = gate.deleteField;
