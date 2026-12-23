/** Moving the site between Firestore and its Supabase copy, and keeping the copy complete. */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getApp } from 'firebase-admin/app';
import { FieldValue, Timestamp, getFirestore, type CollectionReference, type Firestore, type WriteBatch } from 'firebase-admin/firestore';
import { initTelemetryFirebaseAdmin } from './telemetry/_shared.js';

export type SiteMode = 'off' | 'firebase' | 'supabase';
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type WriteOp = { t: 'set' | 'merge' | 'update'; p: string; d: { [key: string]: Json } } | { t: 'delete'; p: string };

const PROJECT = 'hpservices-29a44';
const LIMIT_CHECK_DOC = 'metadata/limit_check';
const REPLAY_DOC = 'metadata/site_replay';
const SMALL_COLLECTION = 200;

export function siteCopy(): SupabaseClient {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) throw new Error('CONFIG_ERROR: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are missing');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function call<T>(sb: SupabaseClient, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

export const siteMode = (sb: SupabaseClient) => call<SiteMode>(sb, 'site_mode');

export function siteFirestore(): Firestore {
  initTelemetryFirebaseAdmin();
  return getFirestore();
}

/** One real read and one real write, answered at once (the admin library would retry for a minute). */
export async function isLimitUsedUp(): Promise<boolean> {
  initTelemetryFirebaseAdmin();
  const token = (await getApp().options.credential!.getAccessToken()).access_token;
  const doc = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/${LIMIT_CHECK_DOC}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const answers = await Promise.all([
    fetch(doc, { headers, signal: AbortSignal.timeout(8000) }),
    fetch(doc, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ fields: { at: { timestampValue: new Date().toISOString() } } }),
      signal: AbortSignal.timeout(8000),
    }),
  ]);
  const unexpected = answers.find((r) => ![200, 404, 429].includes(r.status));
  if (unexpected) throw new Error(`Firestore check answered HTTP ${unexpected.status}`);
  return answers.some((r) => r.status === 429);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Moves the whole site to the copy, but only after seeing for itself that the limit is used up. */
export async function trip(sb: SupabaseClient): Promise<SiteMode> {
  const mode = await siteMode(sb);
  if (mode !== 'firebase') return mode;
  if (!(await call<boolean>(sb, 'site_claim_check', { p_seconds: 15 }))) {
    // Another page's check is running; wait for its result.
    await pause(2500);
    return siteMode(sb);
  }
  if (!(await isLimitUsedUp())) return 'firebase';
  return call<SiteMode>(sb, 'site_switch', { p_mode: 'supabase', p_reason: 'daily limit used up' });
}

/** A stored value as Firestore's admin library takes it. "Now" is the moment the change was made. */
export function toFirestore(v: Json, atMicros: number): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((item) => toFirestore(item, atMicros));
  if (typeof v.__ts === 'number') return timestamp(v.__ts);
  switch (v.__op) {
    case 'now': return timestamp(atMicros);
    case 'inc': return FieldValue.increment(v.n as number);
    case 'union': return FieldValue.arrayUnion(...(v.v as Json[]).map((item) => toFirestore(item, atMicros)));
    case 'remove': return FieldValue.arrayRemove(...(v.v as Json[]).map((item) => toFirestore(item, atMicros)));
    case 'delete': return FieldValue.delete();
  }
  return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, toFirestore(item, atMicros)]));
}
const timestamp = (micros: number) => {
  const seconds = Math.floor(micros / 1_000_000);
  return new Timestamp(seconds, (micros - seconds * 1_000_000) * 1000);
};

export function fromFirestore(v: unknown): Json {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'object') return v as Json;
  if (Array.isArray(v)) return v.map(fromFirestore);
  if (v instanceof Timestamp) return { __ts: v.seconds * 1_000_000 + Math.floor(v.nanoseconds / 1000) };
  if (Object.getPrototypeOf(v) !== Object.prototype) throw new Error(`Unsupported stored value: ${v.constructor?.name}`);
  return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, fromFirestore(item)]));
}

function addToBatch(db: Firestore, batch: WriteBatch, op: WriteOp, at: number): void {
  const ref = db.doc(op.p);
  if (op.t === 'delete') batch.delete(ref);
  else if (op.t === 'update') batch.update(ref, toFirestore(op.d, at) as Record<string, any>);
  else batch.set(ref, toFirestore(op.d, at) as Record<string, any>, { merge: op.t === 'merge' });
}

interface OutboxRow {
  seq: number;
  ops: { at: number; ops: WriteOp[] };
}

/** Writes the waiting changes to Firestore in order. False when time ran out before the end. */
export async function replay(sb: SupabaseClient, db: Firestore, deadline: number): Promise<boolean> {
  // The last change written is stored together with the change itself, so none is written twice.
  const marker = db.doc(REPLAY_DOC);
  let last = Number((await marker.get()).data()?.lastSeq ?? 0);
  for (;;) {
    const { data, error } = await sb.from('site_outbox').select('seq, ops').order('seq').limit(100);
    if (error) throw new Error(`site_outbox: ${error.message}`);
    const rows = (data ?? []) as OutboxRow[];
    if (rows.length === 0) return true;
    for (const row of rows) {
      if (Date.now() > deadline) return false;
      if (row.seq > last) {
        const commit = (ops: WriteOp[]) => {
          const batch = db.batch();
          ops.forEach((op) => addToBatch(db, batch, op, row.ops.at));
          batch.set(marker, { lastSeq: row.seq });
          return batch.commit();
        };
        try {
          await commit(row.ops.ops);
        } catch (err) {
          if ((err as { code?: unknown }).code !== 5) throw err;
          // An entry it changes no longer exists on Firestore: keep the rest of the change.
          const exists = await Promise.all(row.ops.ops.map(async (op) => op.t !== 'update' || (await db.doc(op.p).get()).exists));
          console.warn('[siteDatabase] skipped updates of missing entries:', row.ops.ops.filter((_, i) => !exists[i]).map((op) => op.p));
          await commit(row.ops.ops.filter((_, i) => exists[i]));
        }
        last = row.seq;
      }
      const { error: doneError } = await sb.from('site_outbox').delete().eq('seq', row.seq);
      if (doneError) throw new Error(`site_outbox: ${doneError.message}`);
    }
  }
}

/** Back to Firestore once it answers again and has every change made meanwhile. */
export async function returnToFirestore(sb: SupabaseClient, deadline: number): Promise<SiteMode> {
  const mode = await siteMode(sb);
  if (mode !== 'supabase') return mode;
  if (!(await call<boolean>(sb, 'site_claim_check', { p_seconds: 240 }))) return mode;
  if (await isLimitUsedUp()) return mode;
  const db = siteFirestore();
  // Changes can arrive while the last ones are being written; site_switch refuses until none is left.
  while (await replay(sb, db, deadline)) {
    const now = await call<SiteMode>(sb, 'site_switch', { p_mode: 'firebase', p_reason: 'limit reset' });
    if (now === 'firebase') return now;
  }
  return 'supabase';
}

// ───────────── keeping the copy complete ─────────────

async function allCollections(db: Firestore): Promise<CollectionReference[]> {
  const roots = await db.listCollections();
  const nested = await Promise.all(
    roots.filter((c) => c.id === 'assignments').map(async (c) => Promise.all((await c.listDocuments()).map((d) => d.listCollections())))
  );
  return [...roots, ...nested.flat(2)];
}

async function copyDocs(sb: SupabaseClient, docs: FirebaseFirestore.QueryDocumentSnapshot[]): Promise<void> {
  for (let i = 0; i < docs.length; i += 100) {
    await call(sb, 'site_copy', { docs: docs.slice(i, i + 100).map((d) => ({ p: d.ref.path, d: fromFirestore(d.data()) })) });
  }
}

async function copiedIds(sb: SupabaseClient, parent: string): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    let q = sb.from('site_docs').select('id').eq('parent', parent).order('id').limit(1000);
    if (ids.length > 0) q = q.gt('id', ids[ids.length - 1]);
    const { data, error } = await q;
    if (error) throw new Error(`site_docs: ${error.message}`);
    ids.push(...(data ?? []).map((r) => r.id as string));
    if ((data ?? []).length < 1000) return ids;
  }
}

async function removeExtra(sb: SupabaseClient, parent: string, kept: Set<string>): Promise<number> {
  const extra = (await copiedIds(sb, parent)).filter((id) => !kept.has(id));
  for (let i = 0; i < extra.length; i += 100) {
    const { error } = await sb.from('site_docs').delete().eq('parent', parent).in('id', extra.slice(i, i + 100));
    if (error) throw new Error(`site_docs: ${error.message}`);
  }
  return extra.length;
}

/** Copies every entry of a collection. Costs one Firestore read per entry. */
async function copyWhole(sb: SupabaseClient, coll: CollectionReference): Promise<number> {
  const seen = new Set<string>();
  let after: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    const base = coll.orderBy('__name__').limit(300);
    const page = await (after ? base.startAfter(after) : base).get();
    await copyDocs(sb, page.docs);
    page.docs.forEach((d) => seen.add(d.id));
    if (page.size < 300) break;
    after = page.docs[page.docs.length - 1];
  }
  await removeExtra(sb, coll.path, seen);
  return seen.size;
}

export async function copyEverything(sb: SupabaseClient, db: Firestore, log: (line: string) => void = () => undefined): Promise<number> {
  let total = 0;
  for (const coll of await allCollections(db)) {
    const n = await copyWhole(sb, coll);
    total += n;
    log(`${coll.path}: ${n}`);
  }
  return total;
}

/** Brings in what the background copying missed, reading only what changed since `since`. */
export async function compareCopy(sb: SupabaseClient, db: Firestore, since: Date): Promise<Record<string, number>> {
  const report: Record<string, number> = {};
  for (const coll of await allCollections(db)) {
    const count = (await coll.count().get()).data().count;
    if (count <= SMALL_COLLECTION) {
      report[coll.path] = await copyWhole(sb, coll);
      continue;
    }
    for (const field of ['updatedAt', 'createdAt']) {
      const changed = await coll.where(field, '>', Timestamp.fromDate(since)).get();
      await copyDocs(sb, changed.docs);
      report[coll.path] = (report[coll.path] ?? 0) + changed.size;
    }
    const { count: copied, error } = await sb.from('site_docs').select('id', { count: 'exact', head: true }).eq('parent', coll.path);
    if (error) throw new Error(`site_docs: ${error.message}`);
    if (copied !== count) report[coll.path] = await copyWhole(sb, coll);
  }
  return report;
}

export async function dailyCompare(sb: SupabaseClient): Promise<Record<string, number> | null> {
  if (!(await call<boolean>(sb, 'site_claim_compare'))) return null;
  // Two days back, so a day that failed is covered by the next one.
  return compareCopy(sb, siteFirestore(), new Date(Date.now() - 48 * 60 * 60_000));
}

// ───────────── server features reading what the site shows ─────────────

interface SiteDoc {
  exists: boolean;
  data: () => Record<string, any> | undefined;
}
/** The few Firestore reads the server features use, answered by either database. */
export interface SiteReader {
  collection(name: string): {
    doc(id: string): { get(): Promise<SiteDoc> };
    where(field: string, op: 'in', values: string[]): { get(): Promise<{ docs: SiteDoc[] }> };
  };
}

export function copyReader(sb: SupabaseClient): SiteReader {
  const asDoc = (data?: Json): SiteDoc => ({
    exists: data !== undefined,
    data: () => (data === undefined ? undefined : (toFirestore(data, 0) as Record<string, any>)),
  });
  const rows = async (q: PromiseLike<{ data: { data: Json }[] | null; error: { message: string } | null }>) => {
    const { data, error } = await q;
    if (error) throw new Error(`site_docs: ${error.message}`);
    return data ?? [];
  };
  return {
    collection: (name) => ({
      doc: (id) => ({ get: async () => asDoc((await rows(sb.from('site_docs').select('data').eq('path', `${name}/${id}`)))[0]?.data) }),
      where: (field, _op, values) => ({
        get: async () => {
          const docs: SiteDoc[] = [];
          for (let from = 0; ; from += 1000) {
            const page = await rows(
              sb.from('site_docs').select('data').eq('parent', name).in(`data->>${field}`, values).order('id').range(from, from + 999)
            );
            docs.push(...page.map((r) => asDoc(r.data)));
            if (page.length < 1000) return { docs };
          }
        },
      }),
    }),
  };
}

const MODE_FRESH_MS = 30_000;
const MODE_USABLE_MS = 5 * 60_000;
let known: { mode: SiteMode; at: number } | null = null;
let asking: Promise<SiteMode> | null = null;

function askMode(): Promise<SiteMode> {
  asking ??= (async () => {
    try {
      return await Promise.race([siteMode(siteCopy()), pause(1500).then((): SiteMode => 'firebase')]);
    } catch {
      return 'firebase';
    }
  })().then((mode) => {
    known = { mode, at: Date.now() };
    asking = null;
    return mode;
  });
  return asking;
}

/** The database the site is on now. A recent answer is used at once and renewed behind the scenes. */
export async function siteReader(): Promise<SiteReader> {
  const age = known ? Date.now() - known.at : Infinity;
  const renewed = age > MODE_FRESH_MS ? askMode() : null;
  const mode = renewed && age > MODE_USABLE_MS ? await renewed : known!.mode;
  return mode === 'supabase' ? copyReader(siteCopy()) : (getFirestore() as unknown as SiteReader);
}
