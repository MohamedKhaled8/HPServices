import test from 'node:test';
import assert from 'node:assert/strict';
import { createGate } from './gate.ts';
import type { ReadQuery } from './codec.ts';

type Entry = Record<string, any>;
const DAY = 24 * 60 * 60_000;

/** A Firestore and a copy that hold what the test says, and count what is read from Firestore. */
function setup(options: { firestore: Record<string, Entry>; copy: Record<string, Entry>; ready?: boolean; onCopy?: boolean; copyFails?: boolean; copyHangs?: boolean }) {
  let reads = 0;
  let fullReads = 0;
  const coll = { type: 'collection', path: 'assignments/track1/files', firestore: {} };
  const snap = (id: string, data: Entry) => ({ id, data: () => data, metadata: { fromCache: false } });
  class Timestamp {
    ms: number;
    constructor(seconds: number, nanoseconds: number) {
      this.ms = seconds * 1000 + nanoseconds / 1e6;
    }
    static fromMillis = (ms: number) => new Timestamp(ms / 1000, 0);
    toMillis = () => this.ms;
    get seconds() {
      return Math.floor(this.ms / 1000);
    }
    get nanoseconds() {
      return 0;
    }
  }
  const native = {
    Timestamp,
    doc: (_db: unknown, path: string) => ({ type: 'document', path, id: path.split('/').pop() }),
    where: (field: string, _op: string, value: { ms: number }) => ({ type: 'where', field, value }),
    query: (_base: unknown, filter: { field: string; value: { ms: number } }) => ({ type: 'query', firestore: {}, filter }),
    getDocs: async (q: { filter?: { field: string; value: { ms: number } } }) => {
      const docs = Object.entries(options.firestore)
        .filter(([, d]) => !q.filter || (d[q.filter.field] ?? 0) > q.filter.value.ms)
        .map(([id, d]) => snap(id, d));
      reads += Math.max(1, docs.length);
      if (!q.filter) fullReads += 1;
      return { docs, size: docs.length, empty: docs.length === 0, metadata: { fromCache: false } };
    },
    getCountFromServer: async () => {
      const count = Object.keys(options.firestore).length;
      reads += Math.max(1, Math.ceil(count / 1000));
      return { data: () => ({ count }) };
    },
  };
  const site = {
    onCopy: options.onCopy ?? false,
    copyReady: async () => options.ready ?? true,
    onChange: () => () => undefined,
    suspect: async () => undefined,
    read: async ([q]: ReadQuery[]) => {
      if (options.copyFails) throw new Error('the copy is down');
      if (options.copyHangs) return new Promise(() => undefined);
      const ids = Object.keys(options.copy).sort().filter((id) => !q.after || id > q.after.id).slice(0, q.limit);
      return [{ docs: ids.map((id) => ({ p: `${coll.path}/${id}`, d: options.copy[id] })) }];
    },
  };
  const env = { visible: () => true, wait: async () => undefined };
  // Only a copy that never answers may run into the time limit.
  if (!options.copyHangs) env.wait = () => new Promise(() => undefined);
  const gate = createGate(native as never, site as never, env);
  return { list: () => gate.getWholeList(coll as never), cost: () => ({ reads, fullReads }) };
}

const many = (n: number, at = Date.now() - 30 * DAY) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${String(i).padStart(5, '0')}`, { name: `file ${i}`, uploadedAt: at }]));
const asObject = (list: { docs: { id: string; data: () => unknown }[] }) => Object.fromEntries(list.docs.map((d) => [d.id, d.data()]));

test('a whole list comes from the copy, over several pages, for almost no reads', async () => {
  const all = many(2345);
  const s = setup({ firestore: all, copy: all });
  const list = await s.list();
  assert.deepEqual(asObject(list), all);
  assert.deepEqual(list.docs.map((d) => d.id), Object.keys(all));
  assert.equal(list.size, 2345);
  assert.deepEqual(s.cost(), { reads: 6, fullReads: 0 });
});

test('a file added or renamed today shows even when the copy does not have it yet', async () => {
  const copy = many(50);
  const now = Date.now() - 1000;
  const firestore = { ...copy, f00003: { ...copy.f00003, name: 'renamed', updatedAt: now }, a_new: { name: 'new', uploadedAt: now } };
  const s = setup({ firestore, copy });
  const list = await s.list();
  assert.deepEqual(asObject(list), firestore);
  assert.equal(list.docs[0].id, 'a_new');
  assert.equal(s.cost().fullReads, 0);
});

test('a file deleted on Firestore but still in the copy never shows', async () => {
  const copy = many(50);
  const { f00007: _gone, ...firestore } = copy;
  const s = setup({ firestore, copy });
  assert.deepEqual(asObject(await s.list()), firestore);
  assert.equal(s.cost().fullReads, 1);
});

test('an old entry missing from the copy still shows', async () => {
  const firestore = many(50);
  const { f00007: _missing, ...copy } = firestore;
  assert.deepEqual(asObject(await setup({ firestore, copy }).list()), firestore);
});

test('Firestore gives the list when the copy is not ready, fails or never answers', async () => {
  const firestore = many(50);
  for (const problem of [{ ready: false }, { copyFails: true }, { copyHangs: true }]) {
    const s = setup({ firestore, copy: {}, ...problem });
    assert.deepEqual(asObject(await s.list()), firestore, JSON.stringify(problem));
    assert.equal(s.cost().fullReads, 1);
  }
});

test('while the daily limit is used up the whole list comes from the copy only', async () => {
  const copy = many(1500);
  const s = setup({ firestore: {}, copy, onCopy: true });
  assert.deepEqual(asObject(await s.list()), copy);
  assert.deepEqual(s.cost(), { reads: 0, fullReads: 0 });
});

test('empty and small lists are read directly', async () => {
  const none = await setup({ firestore: {}, copy: {} }).list();
  assert.equal(none.empty, true);
  const few = many(3);
  assert.deepEqual(asObject(await setup({ firestore: few, copy: {} }).list()), few);
});
