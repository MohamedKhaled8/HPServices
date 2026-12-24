/** Moving the site between Firestore and its Supabase copy, and keeping the copy complete. */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getApp } from 'firebase-admin/app';
import { FieldPath, FieldValue, Timestamp, getFirestore, type CollectionReference, type Firestore, type WriteBatch } from 'firebase-admin/firestore';
import { tellOwner } from './_ownerMail.js';
import { initTelemetryFirebaseAdmin } from './telemetry/_shared.js';

export type SiteMode = 'off' | 'firebase' | 'supabase';
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type WriteOp = { t: 'set' | 'merge' | 'update'; p: string; d: { [key: string]: Json } } | { t: 'delete'; p: string };

const PROJECT = 'hpservices-29a44';
const LIMIT_CHECK_DOC = 'metadata/limit_check';
const REPLAY_DOC = 'metadata/site_replay';
/** Read as a whole every time: some of these entries carry no time of change. */
const SMALL_COLLECTION = 60;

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
    // Another page's check is running; wait for its result (the check itself takes up to 8 seconds).
    for (let i = 0; i < 4; i++) {
      await pause(2500);
      const now = await siteMode(sb);
      if (now !== 'firebase') return now;
    }
    return 'firebase';
  }
  if (!(await isLimitUsedUp())) return 'firebase';
  const now = await call<SiteMode>(sb, 'site_switch', { p_mode: 'supabase', p_reason: 'daily limit used up' });
  if (now === 'supabase') await tellOwner('onCopy');
  return now;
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
    if (now === 'firebase') {
      await tellOwner('back');
      return now;
    }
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

async function removeCopied(sb: SupabaseClient, parent: string, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await sb.from('site_docs').delete().eq('parent', parent).in('id', ids.slice(i, i + 100));
    if (error) throw new Error(`site_docs: ${error.message}`);
  }
}

/** Counts Firestore reads, and stops the work when the allowance or the time is over. What is copied stays. */
export class ReadBudget {
  used = 0;
  readonly max: number;
  readonly deadline: number;
  constructor(max: number, deadline: number) {
    this.max = max;
    this.deadline = deadline;
  }
  get left(): number {
    return this.max - this.used;
  }
  /** Firestore bills an empty answer as one read. */
  spend(n: number): void {
    this.used += Math.max(1, n);
    this.check();
  }
  check(): void {
    if (this.used >= this.max) throw new Error(`stopped at the limit of ${this.max} reads`);
    if (Date.now() > this.deadline) throw new Error('stopped: out of time, continues on the next run');
  }
}

const byId = FieldPath.documentId();

/** Copies the entries whose id is in [from, to). Returns their ids. */
async function copyRange(sb: SupabaseClient, coll: CollectionReference, budget: ReadBudget, from?: string, to?: string): Promise<Set<string>> {
  const seen = new Set<string>();
  let after: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    budget.check();
    let q = coll.orderBy(byId).limit(300);
    if (from !== undefined) q = q.where(byId, '>=', from);
    if (to !== undefined) q = q.where(byId, '<', to);
    const page = await (after ? q.startAfter(after) : q).get();
    await copyDocs(sb, page.docs);
    page.docs.forEach((d) => seen.add(d.id));
    budget.spend(page.size);
    if (page.size < 300) return seen;
    after = page.docs[page.docs.length - 1];
  }
}

/** Copies every entry of a collection. Costs one Firestore read per entry. */
async function copyWhole(sb: SupabaseClient, coll: CollectionReference, budget: ReadBudget): Promise<number> {
  const seen = await copyRange(sb, coll, budget);
  await removeCopied(sb, coll.path, (await copiedIds(sb, coll.path)).filter((id) => !seen.has(id)));
  return seen.size;
}

/** Runs one job per item, four at a time. */
async function inParallel<T>(items: T[], job: (item: T) => Promise<void>): Promise<void> {
  const waiting = [...items];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await job(item);
    })
  );
}

export async function copyEverything(sb: SupabaseClient, db: Firestore, log: (line: string) => void = () => undefined): Promise<number> {
  let total = 0;
  for (const coll of await allCollections(db)) {
    const n = await copyWhole(sb, coll, new ReadBudget(Infinity, Infinity));
    total += n;
    log(`${coll.path}: ${n}`);
  }
  return total;
}

/**
 * Finds the entries that exist in only one of the two places by comparing counts of smaller and smaller
 * parts, and reads only those parts. A count costs one read per 1,000 entries. True when nothing differed.
 */
async function matchEntries(sb: SupabaseClient, coll: CollectionReference, budget: ReadBudget): Promise<boolean> {
  const ids = (await copiedIds(sb, coll.path)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const match = async (start: number, end: number, from?: string, to?: string): Promise<boolean> => {
    budget.check();
    let q: FirebaseFirestore.Query = coll;
    if (from !== undefined) q = q.where(byId, '>=', from);
    if (to !== undefined) q = q.where(byId, '<', to);
    const count = (await q.count().get()).data().count;
    budget.spend(Math.ceil(count / 1000));
    const copied = end - start;
    if (count === copied) return true;
    if (copied < 2 || Math.max(count, copied) <= 20) {
      const seen = await copyRange(sb, coll, budget, from, to);
      await removeCopied(sb, coll.path, ids.slice(start, end).filter((id) => !seen.has(id)));
    } else {
      const middle = (start + end) >> 1;
      await match(start, middle, from, ids[middle]);
      await match(middle, end, ids[middle], to);
    }
    return false;
  };
  return match(0, ids.length);
}

/**
 * Brings the copy up to date, reading only what is missing or changed since `since`.
 * Returns the collections whose entries still differ (none when the two are the same).
 */
export async function syncCopy(sb: SupabaseClient, db: Firestore, since: Date, budget: ReadBudget): Promise<string[]> {
  const from = Timestamp.fromDate(since);
  const students = new Set<string>();
  const different: string[] = [];
  const collections = await allCollections(db);

  await inParallel(collections, async (coll) => {
    const { count: copied, error } = await sb.from('site_docs').select('id', { count: 'exact', head: true }).eq('parent', coll.path);
    if (error) throw new Error(`site_docs: ${error.message}`);
    if ((copied ?? 0) <= SMALL_COLLECTION) return; // read as a whole below
    const changed: FirebaseFirestore.Query[] = ['updatedAt', 'createdAt', 'uploadedAt'].map((f) => coll.where(f, '>', from));
    // The one change to a student that leaves no Firestore time mark.
    if (coll.path === 'students') changed.push(coll.where('requestIndexCheckedAt', '>', since.getTime()));
    for (const q of changed) {
      budget.check();
      const { docs } = await q.limit(Math.min(budget.left + 1, 5000)).get();
      await copyDocs(sb, docs);
      budget.spend(docs.length);
      if (coll.path.startsWith('serviceRequests_')) docs.forEach((d) => students.add(String(d.data().studentId || '')));
    }
  });
  // Sending a request also notes it on the student's own entry.
  const ids = [...students].filter((id) => id && !id.includes('/'));
  for (let i = 0; i < ids.length; i += 100) {
    budget.check();
    const docs = await db.getAll(...ids.slice(i, i + 100).map((id) => db.doc(`students/${id}`)));
    await copyDocs(sb, docs.filter((d): d is FirebaseFirestore.QueryDocumentSnapshot => d.exists));
    budget.spend(docs.length);
  }

  await inParallel(collections, async (coll) => {
    const { count: copied } = await sb.from('site_docs').select('id', { count: 'exact', head: true }).eq('parent', coll.path);
    if (copied !== null && copied > 0 && copied <= SMALL_COLLECTION) await copyWhole(sb, coll, budget);
    // Again after a repair, because entries may come and go meanwhile.
    for (let attempt = 0; attempt < 3; attempt++) if (await matchEntries(sb, coll, budget)) return;
    different.push(coll.path);
  });
  return different;
}

// The first full copy was cut short by the daily limit; the site finishes it by itself after the reset.
const RUN_READS = 3000;
const DAY_READS = 6000;

interface CopyNote {
  day: string;
  reads: number;
  result: string;
}

/**
 * Finishes the first copy and turns the switch on, only when both databases hold the same entries.
 * Each run is charged its whole allowance in advance, so runs that are cut off cannot use up the day.
 */
export async function finishFirstCopy(sb: SupabaseClient, deadline: number, limitUsedUp = isLimitUsedUp, firestore = siteFirestore): Promise<SiteMode> {
  const mode = await siteMode(sb);
  if (mode !== 'off') return mode;
  const { data: state, error } = await sb.from('site_state').select('reason, copied_at').eq('only_row', true).single();
  if (error) throw new Error(`site_state: ${error.message}`);
  if (!state.copied_at) return 'off'; // no first copy to finish
  if (!(await call<boolean>(sb, 'site_claim_check', { p_seconds: 600 }))) return 'off';
  if (await limitUsedUp()) return 'off';

  // Firestore's day starts at 08:00 UTC (07:00 in summer).
  const day = new Date(Date.now() - 8 * 3600_000).toISOString().slice(0, 10);
  let note: CopyNote | null = null;
  try {
    note = JSON.parse(state.reason) as CopyNote;
  } catch {
    /* first run */
  }
  const before = note?.day === day ? note.reads : 0;
  if (before + RUN_READS > DAY_READS) return 'off';
  const save = async (values: Record<string, unknown>) => {
    const { error: saveError } = await sb.from('site_state').update(values).eq('only_row', true);
    if (saveError) throw new Error(`site_state: ${saveError.message}`);
  };
  await save({ reason: JSON.stringify({ day, reads: before + RUN_READS, result: 'running' }) });

  const started = new Date();
  const budget = new ReadBudget(RUN_READS, deadline);
  let result = '';
  try {
    // Five minutes earlier, for changes that were on their way when the copy began.
    const different = await syncCopy(sb, firestore(), new Date(Date.parse(state.copied_at) - 5 * 60_000), budget);
    if (different.length > 0) result = `still different: ${different.join(', ')}`;
  } catch (err) {
    result = err instanceof Error ? err.message : String(err);
  }
  if (result) {
    console.warn('[siteDatabase] first copy not finished:', result);
    await save({ reason: JSON.stringify({ day, reads: before + budget.used, result }) });
    return 'off';
  }
  await save({ copied_at: started.toISOString() });
  return call<SiteMode>(sb, 'site_switch', { p_mode: 'firebase', p_reason: `first copy finished with ${budget.used} reads` });
}

/** Once a day, soon after the reset: finish the first copy, go back to Firestore, or check the copy. */
export async function daily(sb: SupabaseClient, deadline: number): Promise<Record<string, unknown>> {
  let mode = await siteMode(sb);
  if (mode === 'off') return { mode: await finishFirstCopy(sb, deadline) };
  if (mode === 'supabase') mode = await returnToFirestore(sb, deadline);
  if (mode !== 'firebase' || !(await call<boolean>(sb, 'site_claim_compare'))) return { mode };
  const budget = new ReadBudget(2000, deadline);
  // Two days back, so a day that failed is covered by the next one.
  const different = await syncCopy(sb, siteFirestore(), new Date(Date.now() - 48 * 60 * 60_000), budget);
  return { mode, reads: budget.used, different };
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
