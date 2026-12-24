/**
 * The Firestore functions the site uses, with a second home: while Firestore's daily limit is used
 * up, the same calls read from and save to the Supabase copy. Call sites do not change.
 *
 * Saving goes straight to Firestore's server instead of its offline queue. The queue keeps retrying in
 * silence when the limit is used up, so a page would wait forever and the change would stay on one device.
 */
import type * as Firestore from '@firebase/firestore';
import { decode, encode, writeMarks, type Json, type ReadQuery, type ReadResult, type WriteOp } from './codec.ts';
import { TRY_AGAIN_MESSAGE } from '../../utils/limitWords.ts';
import { errorCode, isNoAnswerError, isQuotaError, type SiteDatabase } from './siteDatabase.ts';

type Native = typeof Firestore;
type Db = Firestore.Firestore;
type DocRef = Firestore.DocumentReference;
type AnyQuery = Firestore.Query;
type Data = Record<string, unknown>;

type PendingWrite = { ref: DocRef } & ({ t: 'set' | 'merge' | 'update'; data: Data } | { t: 'delete' });

const SLOW_READ_MS = 4000;
const SAVE_TIMEOUT_MS = 30_000;
const POLL_MS = 10_000;

const SMALL_LIST = 20;
const COPY_PAGE = 1000;
const WHOLE_LIST_MS = 20_000;
/** The daily check brings older changes into the copy; the last day's are asked from Firestore. */
const RECENT_MS = 26 * 60 * 60_000;
const TIME_MARKS = ['updatedAt', 'createdAt', 'uploadedAt'];

/** Pages show this error's text as it is, so it must not mention the limit. The code still tells the site's own code. */
const forPage = (err: unknown): unknown => {
  if (isQuotaError(err)) Object.assign(err as object, { message: TRY_AGAIN_MESSAGE, code: 'resource-exhausted' });
  return err;
};

export function createGate(native: Native, site: SiteDatabase, env: { visible: () => boolean; wait: (ms: number) => Promise<void> }) {
  // ── remembering what each query asks for, because Firestore's own objects do not tell ──
  const constraints = new WeakMap<object, (q: ReadQuery) => void>();
  const conditions = new WeakMap<object, () => Json>();
  const queries = new WeakMap<object, ReadQuery>();
  const idFields = new WeakSet<object>();
  /** A page cursor from the copy; turned into values Firestore understands when the query is built. */
  const cursors = new WeakMap<object, CopySnapshot>();

  const mark = <T extends object>(value: T, asJson: (e: typeof encode) => Json): T => {
    writeMarks.set(value, asJson);
    return value;
  };
  const fieldName = (field: unknown): string => (typeof field === 'object' && field && idFields.has(field) ? '__name__' : String(field));

  const askOf = (target: AnyQuery | DocRef): ReadQuery => {
    const known = queries.get(target);
    if (known) return known;
    if (target.type === 'document' || target.type === 'collection') {
      const path = (target as DocRef).path;
      return target.type === 'document' ? { path } : { parent: path };
    }
    throw new Error('This query was not built through the site database module');
  };

  // ── answers from the copy, shaped like Firestore's ──
  class CopySnapshot {
    readonly id: string;
    readonly ref: DocRef;
    readonly metadata = { fromCache: false, hasPendingWrites: false };
    readonly raw: { [key: string]: Json } | null;
    constructor(ref: DocRef, raw: { [key: string]: Json } | null) {
      this.ref = ref;
      this.id = ref.id;
      this.raw = raw;
    }
    exists(): boolean {
      return this.raw !== null;
    }
    data(): Data | undefined {
      return this.raw === null ? undefined : (decode(this.raw, (s, n) => new native.Timestamp(s, n)) as Data);
    }
    get(field: unknown): unknown {
      if (fieldName(field) === '__name__') return this.id;
      return String(field).split('.').reduce<unknown>((at, key) => (at as Data | undefined)?.[key], this.data());
    }
  }

  const docSnapshot = (ref: DocRef, r: ReadResult) => new CopySnapshot(ref, r.docs?.[0]?.d ?? null) as unknown as Firestore.DocumentSnapshot;
  const querySnapshot = (q: AnyQuery, r: ReadResult) => {
    const docs = (r.docs ?? []).map((d) => new CopySnapshot(native.doc(q.firestore, d.p), d.d));
    return {
      query: q,
      docs,
      size: docs.length,
      empty: docs.length === 0,
      metadata: { fromCache: false, hasPendingWrites: false },
      forEach: (fn: (d: CopySnapshot) => void) => docs.forEach((d) => fn(d)),
    } as unknown as Firestore.QuerySnapshot;
  };

  // ── reading ──

  /** Firestore's answer; or the copy's, as soon as it is known that Firestore cannot answer. */
  function readThrough<T>(fromFirestore: () => Promise<T>, fromCopy: () => Promise<T>, isStale: (r: T) => boolean): Promise<T> {
    if (site.onCopy) return fromCopy();
    return new Promise<T>((resolve, reject) => {
      const stop = site.onChange((mode) => {
        if (mode === 'supabase') done(() => fromCopy().then(resolve, reject));
      });
      const slow = setTimeout(() => void site.suspect(), SLOW_READ_MS);
      let finished = false;
      const done = (then: () => void) => {
        if (finished) return;
        finished = true;
        stop();
        clearTimeout(slow);
        then();
      };
      fromFirestore().then(
        async (r) => {
          // Firestore hands out this device's saved answer when its server refuses.
          if (isStale(r)) await site.suspect();
          done(() => resolve(r));
        },
        async (err) => {
          if (isQuotaError(err) || isNoAnswerError(err)) await site.suspect(err);
          done(() => reject(forPage(err)));
        }
      );
    });
  }
  const stale = (r: { metadata: Firestore.SnapshotMetadata }) => r.metadata.fromCache;

  const getDoc = (ref: DocRef) =>
    readThrough(() => native.getDoc(ref), async () => docSnapshot(ref, (await site.read([askOf(ref)]))[0]), stale);

  const getDocs = (q: AnyQuery) =>
    readThrough(() => native.getDocs(q), async () => querySnapshot(q, (await site.read([askOf(q)]))[0]), stale);

  const getCountFromServer = (q: AnyQuery) =>
    readThrough(
      () => native.getCountFromServer(q) as Promise<{ data: () => { count: number } }>,
      async () => {
        const count = (await site.read([{ ...askOf(q), count: 1 }]))[0].count ?? 0;
        return { data: () => ({ count }) };
      },
      () => false
    );

  // ── whole lists, without using up the daily limit ──

  type WholeList = Pick<Firestore.QuerySnapshot, 'docs' | 'size' | 'empty'>;

  async function copiedList(coll: Firestore.CollectionReference): Promise<Firestore.QueryDocumentSnapshot[]> {
    const docs: Firestore.QueryDocumentSnapshot[] = [];
    for (;;) {
      const last = docs[docs.length - 1];
      const ask: ReadQuery = { parent: coll.path, order: [['__name__', 'asc']], limit: COPY_PAGE, ...(last ? { after: { id: last.id } } : {}) };
      const page = querySnapshot(coll, (await site.read([ask]))[0]).docs;
      docs.push(...page);
      if (page.length < COPY_PAGE) return docs;
    }
  }

  /** The list as Firestore has it now, or null when the copy cannot give exactly that. */
  async function listFromCopy(coll: Firestore.CollectionReference): Promise<WholeList | null> {
    if (site.onCopy) {
      const docs = await copiedList(coll);
      return { docs, size: docs.length, empty: docs.length === 0 };
    }
    if (!(await site.copyReady())) return null;
    const count = (await getCountFromServer(coll)).data().count;
    if (count <= SMALL_LIST) return null;
    const since = native.Timestamp.fromMillis(Date.now() - RECENT_MS);
    const [copied, ...recent] = await Promise.all([
      copiedList(coll),
      ...TIME_MARKS.map(async (field) => (await getDocs(query(coll, where(field, '>', since)))).docs),
    ]);
    const byId = new Map([...copied, ...recent.flat()].map((d) => [d.id, d]));
    if (byId.size !== count) return null;
    const docs = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    return { docs, size: docs.length, empty: false };
  }

  /**
   * Every entry of a collection. The copy gives the entries; Firestore only counts them and gives the last
   * day's changes. When the two do not add up, or the copy does not answer, the list is read from Firestore.
   * The copy never holds the "password" field: read `students` with getDocs where it is needed.
   */
  async function getWholeList(coll: Firestore.CollectionReference): Promise<WholeList> {
    const list = await Promise.race([listFromCopy(coll), env.wait(WHOLE_LIST_MS).then(() => null)]).catch(() => null);
    return list ?? getDocs(coll);
  }

  // ── live updates ──

  interface Watcher {
    target: AnyQuery | DocRef;
    ask: ReadQuery;
    tag?: string;
    next: (r: ReadResult) => void;
    error: (err: unknown) => void;
  }
  const watchers = new Set<Watcher>();
  let polling = false;
  let pollAgain = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  /** The copy is asked for all open lists together; lists that did not change cost a few bytes. */
  async function poll(): Promise<void> {
    if (polling) {
      pollAgain = true;
      return;
    }
    clearTimeout(pollTimer);
    if (!site.onCopy || watchers.size === 0) return;
    polling = true;
    const asked = [...watchers];
    try {
      if (env.visible() || asked.some((w) => !w.tag)) {
        const answers = await site.read(asked.map((w) => ({ ...w.ask, ...(w.tag ? { tag: w.tag } : {}) })));
        asked.forEach((w, i) => {
          if (!watchers.has(w) || answers[i].same) return;
          w.tag = answers[i].tag;
          w.next(answers[i]);
        });
      }
    } catch (err) {
      asked.filter((w) => watchers.has(w) && !w.tag).forEach((w) => w.error(err));
    } finally {
      polling = false;
      const again = pollAgain;
      pollAgain = false;
      pollTimer = setTimeout(() => void poll(), again ? 0 : POLL_MS);
    }
  }

  function onSnapshot(target: AnyQuery | DocRef, ...args: unknown[]): () => void {
    const options = typeof args[0] === 'function' || (args[0] as { next?: unknown })?.next ? {} : (args.shift() as object);
    const observer = typeof args[0] === 'function' ? { next: args[0], error: args[1] } : (args[0] as { next?: unknown; error?: unknown });
    const next = (observer.next ?? (() => undefined)) as (s: unknown) => void;
    const error = (observer.error ?? ((e: unknown) => console.error('Uncaught error in snapshot listener:', e))) as (e: unknown) => void;
    let stop: () => void = () => undefined;

    const onFirestore = () => {
      let open = true;
      const unsubscribe = native.onSnapshot(target as DocRef, options, next, async (err) => {
        if (isQuotaError(err) || isNoAnswerError(err)) await site.suspect(err);
        if (open) error(forPage(err));
      });
      // A second look at the same data (no extra cost) that tells when the server itself has answered.
      let answered = false;
      const unsubscribeHealth = native.onSnapshot(
        target as DocRef,
        { includeMetadataChanges: true },
        (s: { metadata: Firestore.SnapshotMetadata }) => {
          if (!s.metadata.fromCache) seen();
        },
        () => seen()
      );
      const slow = setTimeout(() => {
        if (!answered) void site.suspect();
      }, SLOW_READ_MS);
      function seen() {
        answered = true;
        clearTimeout(slow);
        queueMicrotask(() => unsubscribeHealth());
      }
      stop = () => {
        open = false;
        clearTimeout(slow);
        unsubscribe();
        unsubscribeHealth();
      };
    };
    const onCopy = () => {
      const watcher: Watcher = {
        target,
        ask: askOf(target),
        next: (r) => next(target.type === 'document' ? docSnapshot(target as DocRef, r) : querySnapshot(target as AnyQuery, r)),
        error,
      };
      watchers.add(watcher);
      queueMicrotask(() => void poll());
      stop = () => void watchers.delete(watcher);
    };

    const start = () => (site.onCopy ? onCopy() : onFirestore());
    start();
    const stopFollowing = site.onChange(() => {
      stop();
      start();
    });
    return () => {
      stopFollowing();
      stop();
    };
  }

  // ── saving ──

  const toOp = (w: PendingWrite): WriteOp => (w.t === 'delete' ? { t: 'delete', p: w.ref.path } : { t: w.t, p: w.ref.path, d: encode(w.data) });

  const mirror = (writes: PendingWrite[]) => {
    try {
      site.mirror(writes.map(toOp));
    } catch (err) {
      console.warn('Saved on Firestore, not on the copy:', err);
    }
  };

  async function saveOnCopy(writes: PendingWrite[]): Promise<boolean> {
    const saved = await site.writeLive(writes.map(toOp));
    if (saved) void poll();
    return saved;
  }

  const apply = (tx: Firestore.Transaction, w: PendingWrite) => {
    if (w.t === 'delete') tx.delete(w.ref);
    else if (w.t === 'update') tx.update(w.ref, w.data as Firestore.UpdateData<Data>);
    else if (w.t === 'merge') tx.set(w.ref, w.data, { merge: true });
    else tx.set(w.ref, w.data);
  };

  /** One direct save: it either is on the server, or says why not. */
  async function saveOnFirestore(writes: PendingWrite[]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        const saving = native.runTransaction(writes[0].ref.firestore, async (tx) => writes.forEach((w) => apply(tx, w)), { maxAttempts: 1 });
        const timeout = env.wait(SAVE_TIMEOUT_MS).then(() => {
          throw Object.assign(new Error('network error: the save was not confirmed'), { code: 'deadline-exceeded' });
        });
        await Promise.race([saving, timeout]);
        return;
      } catch (err) {
        // "aborted" means another save touched the same entry first, and nothing was saved.
        if (!errorCode(err).includes('aborted') || attempt >= 5) throw err;
        await env.wait(100 * 2 ** attempt * (0.5 + Math.random()));
      }
    }
  }

  async function save(writes: PendingWrite[]): Promise<void> {
    if (writes.length === 0) return;
    if (site.onCopy && (await saveOnCopy(writes))) return;
    try {
      await saveOnFirestore(writes);
    } catch (err) {
      // Only a refusal is safe to send elsewhere: after a lost connection it may already be saved.
      if (!isQuotaError(err)) throw err;
      await site.suspect(err);
      if (site.onCopy && (await saveOnCopy(writes))) return;
      throw forPage(err);
    }
    mirror(writes);
  }

  const setWrite = (ref: DocRef, data: Data, options?: Firestore.SetOptions): PendingWrite => {
    if (options && 'mergeFields' in options) throw new Error('mergeFields is not supported');
    return { t: options && 'merge' in options && options.merge ? 'merge' : 'set', ref, data };
  };
  const updateWrite = (ref: DocRef, first: unknown, ...rest: unknown[]): PendingWrite => {
    if (typeof first !== 'string') return { t: 'update', ref, data: first as Data };
    const all = [first, ...rest];
    return { t: 'update', ref, data: Object.fromEntries(all.flatMap((k, i) => (i % 2 === 0 ? [[k as string, all[i + 1]]] : []))) };
  };

  const setDoc = (ref: DocRef, data: Data, options?: Firestore.SetOptions) => save([setWrite(ref, data, options)]);
  const updateDoc = (ref: DocRef, first: unknown, ...rest: unknown[]) => save([updateWrite(ref, first, ...rest)]);
  const deleteDoc = (ref: DocRef) => save([{ t: 'delete', ref }]);
  const addDoc = async (parent: Firestore.CollectionReference, data: Data) => {
    const ref = native.doc(parent);
    await save([{ t: 'set', ref, data }]);
    return ref;
  };

  function writeBatch(_db: Db) {
    const writes: PendingWrite[] = [];
    let sent = false;
    const add = (w: PendingWrite) => {
      if (sent) throw new Error('A write batch can no longer be used after commit() has been called.');
      writes.push(w);
      return batch;
    };
    const batch = {
      set: (ref: DocRef, data: Data, options?: Firestore.SetOptions) => add(setWrite(ref, data, options)),
      update: (ref: DocRef, first: unknown, ...rest: unknown[]) => add(updateWrite(ref, first, ...rest)),
      delete: (ref: DocRef) => add({ t: 'delete', ref }),
      commit: () => {
        sent = true;
        return save(writes);
      },
    };
    return batch;
  }

  async function runTransaction<T>(db: Db, fn: (tx: Firestore.Transaction) => Promise<T>): Promise<T> {
    let writes: PendingWrite[] = [];
    const recorder = (get: (ref: DocRef) => Promise<unknown>, forward?: Firestore.Transaction) => {
      writes = [];
      const add = (w: PendingWrite) => {
        writes.push(w);
        if (forward) apply(forward, w);
        return tx;
      };
      const tx = {
        get,
        set: (ref: DocRef, data: Data, options?: Firestore.SetOptions) => add(setWrite(ref, data, options)),
        update: (ref: DocRef, first: unknown, ...rest: unknown[]) => add(updateWrite(ref, first, ...rest)),
        delete: (ref: DocRef) => add({ t: 'delete', ref }),
      };
      return tx as unknown as Firestore.Transaction;
    };
    const onCopy = async () => {
      const result = await fn(recorder(async (ref) => docSnapshot(ref, (await site.read([askOf(ref)]))[0])));
      return { result, saved: writes.length === 0 || (await saveOnCopy(writes)) };
    };
    if (site.onCopy) {
      const { result, saved } = await onCopy();
      if (saved) return result;
    }
    try {
      const result = await native.runTransaction(db, (tx) => fn(recorder((ref) => tx.get(ref), tx)), { maxAttempts: 3 });
      mirror(writes);
      return result;
    } catch (err) {
      if (!isQuotaError(err)) throw err;
      await site.suspect(err);
      if (!site.onCopy) throw forPage(err);
      const { result, saved } = await onCopy();
      if (!saved) throw forPage(err);
      return result;
    }
  }

  // ── building queries and special values ──

  const where = (field: string | Firestore.FieldPath, op: Firestore.WhereFilterOp, value: unknown) => {
    const c = native.where(field, op, value);
    const asJson = () => ({ f: fieldName(field), o: op, v: encode(value) });
    conditions.set(c, asJson);
    constraints.set(c, (q) => {
      q.where = [...(q.where ?? []), asJson()];
      if (['<', '<=', '>', '>='].includes(op) && !q.order) q.order = [[fieldName(field), 'asc']];
    });
    return c;
  };
  const group = (kind: 'or' | 'and') => (...parts: Firestore.QueryFilterConstraint[]) => {
    const c = native[kind](...parts);
    const asJson = () => ({ [kind]: parts.map((p) => conditions.get(p)!()) });
    conditions.set(c, asJson);
    constraints.set(c, (q) => {
      q.where = [...(q.where ?? []), asJson()];
    });
    return c;
  };
  const orderBy = (field: string | Firestore.FieldPath, direction: 'asc' | 'desc' = 'asc') => {
    const c = native.orderBy(field, direction);
    constraints.set(c, (q) => {
      const [first, ...others] = q.order ?? [];
      // An order that only came from a range on the same field is replaced by the asked one.
      q.order = first && first[0] !== fieldName(field) ? [first, ...others, [fieldName(field), direction]] : [[fieldName(field), direction], ...others];
    });
    return c;
  };
  const limit = (n: number) => {
    const c = native.limit(n);
    constraints.set(c, (q) => {
      q.limit = n;
    });
    return c;
  };
  const startAfter = (...cursor: unknown[]) => {
    const from = cursor[0];
    const c = from instanceof CopySnapshot ? ({ type: 'startAfter' } as unknown as Firestore.QueryStartAtConstraint) : native.startAfter(...cursor);
    if (from instanceof CopySnapshot) cursors.set(c, from);
    constraints.set(c, (q) => {
      const field = q.order?.[0]?.[0] ?? '__name__';
      const snap = from as Firestore.DocumentSnapshot;
      const isSnapshot = typeof (from as { data?: unknown } | null)?.data === 'function';
      if (!isSnapshot) q.after = field === '__name__' ? { id: String(from) } : { v: encode(from), id: '' };
      else q.after = field === '__name__' ? { id: snap.id } : { v: encode(snap.get(field) ?? null), id: snap.id };
    });
    return c;
  };
  const query = (base: AnyQuery, ...parts: Firestore.QueryConstraint[]) => {
    const ask: ReadQuery = { ...askOf(base) };
    // A cursor needs to know the order, wherever it was written.
    const isCursor = (p: object) => (p as { type?: string }).type === 'startAfter';
    [...parts.filter((p) => !isCursor(p)), ...parts.filter(isCursor)].forEach((p) => {
      const add = constraints.get(p);
      if (!add) throw new Error('This query part is not supported by the site database module');
      add(ask);
    });
    const field = ask.order?.[0]?.[0];
    const usable = parts.map((p) => {
      const from = cursors.get(p);
      return from ? native.startAfter(!field || field === '__name__' ? from.id : from.get(field)) : p;
    });
    const q = native.query(base, ...usable);
    queries.set(q, ask);
    return q;
  };
  const documentId = () => {
    const f = native.documentId();
    idFields.add(f);
    return f;
  };

  return {
    getDoc, getDocs, getCountFromServer, getWholeList, onSnapshot,
    setDoc, updateDoc, deleteDoc, addDoc, writeBatch, runTransaction,
    where, or: group('or'), and: group('and'), orderBy, limit, startAfter, query, documentId,
    serverTimestamp: () => mark(native.serverTimestamp(), () => ({ __op: 'now' })),
    increment: (n: number) => mark(native.increment(n), () => ({ __op: 'inc', n })),
    arrayUnion: (...v: unknown[]) => mark(native.arrayUnion(...v), (e) => ({ __op: 'union', v: v.map(e) })),
    arrayRemove: (...v: unknown[]) => mark(native.arrayRemove(...v), (e) => ({ __op: 'remove', v: v.map(e) })),
    deleteField: () => mark(native.deleteField(), () => ({ __op: 'delete' })),
  };
}
