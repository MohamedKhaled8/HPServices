// Returning to Firestore, and the automation backend's reads.
// Run: node --import tsx --test supabase/tests/server.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { copyReader, fromFirestore, replay, toFirestore } from '../../api/_siteDatabase.ts';

function fakes(rows: { seq: number; ops: { at: number; ops: any[] } }[], options: { missing?: string[]; failAt?: number; keepRow?: number } = {}) {
  const docs = new Map<string, any>();
  const commits: string[][] = [];
  const outbox = [...rows];
  const db: any = {
    doc: (path: string) => ({ path, get: async () => ({ exists: !options.missing?.includes(path), data: () => docs.get(path) }) }),
    batch: () => {
      const ops: [string, string, any?][] = [];
      return {
        set: (r: any, d: any) => ops.push(['set', r.path, d]),
        update: (r: any, d: any) => ops.push(['update', r.path, d]),
        delete: (r: any) => ops.push(['delete', r.path]),
        commit: async () => {
          if (options.failAt === commits.length) { options.failAt = -1; throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { code: 8 }); }
          if (ops.some(([t, p]) => t === 'update' && options.missing?.includes(p))) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
          ops.forEach(([t, p, d]) => t === 'set' && docs.set(p, d));
          commits.push(ops.filter(([, p]) => p !== 'metadata/site_replay').map(([t, p]) => `${t} ${p}`));
        },
      };
    },
  };
  const sb: any = {
    from: () => ({
      select: () => ({ order: () => ({ limit: async (n: number) => ({ data: outbox.slice(0, n), error: null }) }) }),
      delete: () => ({ eq: async (_: string, seq: number) => {
        if (options.keepRow === seq) { options.keepRow = undefined; return { error: { message: 'connection lost' } }; }
        outbox.splice(outbox.findIndex((r) => r.seq === seq), 1); return { error: null };
      } }),
    }),
  };
  return { db, sb, commits, outbox };
}
const row = (seq: number, ...ops: any[]) => ({ seq, ops: { at: 1_700_000_000_000_000 + seq, ops } });
const later = () => Date.now() + 5000;

test('waiting changes are written in order, each once, even after a failure in the middle', async () => {
  const f = fakes([row(1, { t: 'set', p: 'a/1', d: { n: 1 } }), row(2, { t: 'delete', p: 'a/2' }), row(3, { t: 'merge', p: 'a/1', d: { n: { __op: 'inc', n: 1 } } })], { failAt: 2, keepRow: 1 });
  await assert.rejects(replay(f.sb, f.db, later()), /connection lost/); // saved, but not crossed off
  await assert.rejects(replay(f.sb, f.db, later()), /RESOURCE_EXHAUSTED/);
  assert.equal(f.outbox.length, 1, 'what is not written stays waiting');
  assert.equal(await replay(f.sb, f.db, later()), true);
  assert.deepEqual(f.commits, [['set a/1'], ['delete a/2'], ['set a/1']]);
});

test('a change to an entry that is gone does not block the rest', async () => {
  const f = fakes([row(1, { t: 'update', p: 'a/gone', d: { x: 1 } }, { t: 'set', p: 'a/1', d: {} }), row(2, { t: 'delete', p: 'a/3' })], { missing: ['a/gone'] });
  assert.equal(await replay(f.sb, f.db, later()), true);
  assert.deepEqual(f.commits, [['set a/1'], ['delete a/3']]);
});

test('out of time: stops and keeps the rest', async () => {
  const f = fakes([row(1, { t: 'delete', p: 'a/3' })]);
  assert.equal(await replay(f.sb, f.db, Date.now() - 1), false);
  assert.equal(f.outbox.length, 1);
});

test('values survive the trip, and "now" is when the change was made', () => {
  const stored = { s: 'نص', n: 1.5, b: false, z: null, at: new Timestamp(1700000000, 123456000), list: [{ a: 1 }], m: {} };
  assert.deepEqual(toFirestore(fromFirestore(stored), 0), stored);
  assert.deepEqual(toFirestore({ __op: 'now' }, 1_700_000_000_500_000), new Timestamp(1700000000, 500_000_000));
  assert.ok((toFirestore({ __op: 'inc', n: 2 }, 0) as FieldValue).isEqual(FieldValue.increment(2)));
});

test('automation backend: Firestore first, the copy while the limit is used up', async () => {
  const { readSiteDoc } = createRequire(import.meta.url)('../../backend_service/siteDocs.js');
  let mode = 'firebase';
  const tokens: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: any) => {
    if (String(url).endsWith('site_mode')) return Response.json(mode);
    tokens.push(init.headers.Authorization);
    return Response.json({ mode, results: [{ docs: [{ p: 'admins/u', d: { isAdmin: true } }] }] });
  }) as any;
  try {
    const good = { doc: () => ({ get: async () => ({ exists: true, data: () => ({ from: 'firestore' }) }) }) };
    const bad = { doc: () => ({ get: async () => { throw Object.assign(new Error('quota'), { code: 8 }); } }) };
    assert.equal((await readSiteDoc(good, 'admins/u', 't')).data().from, 'firestore');
    await assert.rejects(readSiteDoc(bad, 'admins/u', 't'), /quota/, 'an error that is not the limit stays an error');
    mode = 'supabase';
    assert.equal((await readSiteDoc(bad, 'admins/u', 'my-token')).data().isAdmin, true);
    assert.deepEqual(tokens, ['Bearer my-token']);
  } finally { globalThis.fetch = realFetch; }
});

test('server features read the copy like Firestore', async () => {
  const asked: string[] = [];
  const answer = (rows: any[]) => { const q: any = new Proxy({}, { get: (_t, k) => k === 'then' ? (ok: any) => ok({ data: rows, error: null }) : (...a: any[]) => { asked.push(`${String(k)} ${a.join(' ')}`); return q; } }); return q; };
  const reader = (rows: any[]) => copyReader({ from: () => answer(rows) } as any);
  const missing = await reader([]).collection('admins').doc('u').get();
  assert.deepEqual([missing.exists, missing.data()], [false, undefined]);
  const found = await reader([{ data: { status: 'completed', at: { __ts: 1_000_000 } } }]).collection('serviceRequests_8').where('studentId', 'in', ['a']).get();
  assert.equal(found.docs[0].data()!.status, 'completed');
  assert.ok(found.docs[0].data()!.at instanceof Timestamp);
  assert.ok(asked.includes('eq path admins/u') && asked.includes('in data->>studentId a'));
});
