// The site's Firestore calls against the real SQL (in-memory Postgres) with a stand-in Firestore whose limit can run out.
// Run: PGLITE_DIR=<folder with @electric-sql/pglite> node --test supabase/tests/gate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as sdk from '@firebase/firestore';
import { initializeApp } from 'firebase/app';
import { createGate } from '../../src/modules/databaseFallback/gate.ts';
import { RpcError, SiteDatabase } from '../../src/modules/databaseFallback/siteDatabase.ts';

const from = process.env.PGLITE_DIR ? createRequire(`${process.env.PGLITE_DIR}/x.js`) : createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(from.resolve('@electric-sql/pglite')).href);
const sql = fs.readFileSync(new URL('../migrations/20261224_site_fallback.sql', import.meta.url), 'utf8');
const db = sdk.getFirestore(initializeApp({ projectId: 'demo', apiKey: 'x' }));
const quota = () => Object.assign(new Error('Quota exceeded.'), { code: 'resource-exhausted' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what) => { for (let i = 0; i < 100; i++) { if (ok()) return; await sleep(20); } assert.fail(what); };

async function setup({ mode = 'firebase', uid = 'boss', hang = false } = {}) {
  const pg = new PGlite();
  await pg.exec('create role authenticator noinherit; create role anon; create role authenticated; create role service_role bypassrls;');
  await pg.exec(sql);
  await pg.query(`insert into public.site_docs (path,parent,id,data) values ('admins/boss','admins','boss','{}'), ('students/a','students','a','{"name":"A","email":"a@x"}')`);
  await pg.query(`update public.site_state set mode=$1`, [mode]);
  const w = { limitUsedUp: false, connection: true, dropAnswers: 0, saved: [], trips: 0, probes: 0, pg, watching: 0 };
  const run = (claims, fn, args) => pg.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    const names = Object.keys(args);
    return (await tx.query(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(',')}) r`, names.map((n) => typeof args[n] === 'object' ? JSON.stringify(args[n]) : args[n]))).rows[0].r;
  });
  const claims = { iss: 'https://securetoken.google.com/hpservices-29a44', sub: uid };
  const site = new SiteDatabase({
    rpc: async (fn, args) => {
      if (!w.connection) throw new TypeError('Failed to fetch');
      let r;
      try { r = await run(claims, fn, args); } catch (e) { throw new RpcError(400, e.message); }
      if (w.dropAnswers > 0) { w.dropAnswers--; throw new TypeError('Failed to fetch'); }
      return r;
    },
    server: async (action) => {
      if (action === 'trip') { w.trips++; if (w.limitUsedUp) await pg.query(`update public.site_state set mode='supabase'`); }
      return (await pg.query('select mode from public.site_state')).rows[0].mode;
    },
    probe: async () => { w.probes++; if (w.limitUsedUp) throw quota(); },
    storage: null, online: () => true, newId: () => crypto.randomUUID(), wait: (ms) => sleep(Math.min(ms, 50)),
  });
  const never = new Promise(() => {});
  const answer = (v) => (w.limitUsedUp ? (hang ? never : Promise.reject(quota())) : Promise.resolve(v));
  const native = {
    ...sdk,
    getDoc: (ref) => answer({ from: 'firestore', id: ref.id, metadata: { fromCache: false } }),
    getDocs: () => answer({ from: 'firestore', metadata: { fromCache: false } }),
    getCountFromServer: () => answer({ data: () => ({ count: 77 }) }),
    onSnapshot: (_t, options, next) => {
      w.watching++;
      if (!w.limitUsedUp) queueMicrotask(() => next({ from: 'firestore', metadata: { fromCache: false } }));
      let open = true;
      return () => { if (open) w.watching--; open = false; };
    },
    runTransaction: async (_db, fn) => {
      const ops = [];
      const add = (t) => (ref, data) => { ops.push([t, ref.path, data]); };
      const result = await fn({ get: async (ref) => ({ from: 'firestore', id: ref.id, exists: () => true, data: () => ({ n: 1 }) }), set: add('set'), update: add('update'), delete: add('delete') });
      if (w.limitUsedUp) throw quota();
      w.saved.push(...ops);
      return result;
    },
  };
  const f = createGate(native, site, { visible: () => true, wait: (ms) => (ms > 5000 ? never : sleep(ms)) });
  await site.refresh();
  const copy = async (path) => (await pg.query('select data from public.site_docs where path=$1', [path])).rows[0]?.data;
  return { w, f, site, copy };
}

test('normal day: Firestore answers, and saves reach the copy in the background', async () => {
  const { w, f, copy } = await setup();
  assert.equal((await f.getDoc(sdk.doc(db, 'students/a'))).from, 'firestore');
  await f.setDoc(sdk.doc(db, 'students/a'), { city: 'Cairo', at: f.serverTimestamp(), tags: f.arrayUnion('x') }, { merge: true });
  assert.equal(w.saved.length, 1);
  for (let i = 0; i < 50 && !(await copy('students/a')).city; i++) await sleep(20);
  const d = await copy('students/a');
  assert.deepEqual([d.name, d.city, d.tags, typeof d.at.__ts], ['A', 'Cairo', ['x'], 'number']);
  assert.equal(w.trips, 0);
});

test('limit runs out while sending: the request is saved on the copy and waits for Firestore', async () => {
  const { w, f, site, copy } = await setup({ uid: 'stu' });
  w.limitUsedUp = true;
  await f.setDoc(sdk.doc(db, 'serviceRequests_7/r1'), { studentId: 'stu', status: 'pending', createdAt: f.serverTimestamp() });
  assert.equal(site.onCopy, true);
  assert.equal((await copy('serviceRequests_7/r1')).status, 'pending');
  assert.equal((await w.pg.query('select count(*)::int n from public.site_outbox')).rows[0].n, 1);
  assert.equal(w.saved.length, 0);
  const snap = await f.getDocs(f.query(sdk.collection(db, 'serviceRequests_7'), f.where('studentId', '==', 'stu'), f.orderBy('createdAt', 'desc')));
  assert.equal(snap.docs[0].data().status, 'pending');
  assert.ok(snap.docs[0].data().createdAt.toDate() instanceof Date);
});

test('an answer lost on the way does not save twice', async () => {
  const { w, f, copy } = await setup({ mode: 'supabase' });
  w.dropAnswers = 2;
  await f.updateDoc(sdk.doc(db, 'students/a'), { n: f.increment(1) });
  assert.equal((await copy('students/a')).n, 1);
});

test('no connection anywhere: the save fails loudly, never as done', async () => {
  const { w, f } = await setup({ mode: 'supabase' });
  w.connection = false;
  await assert.rejects(f.setDoc(sdk.doc(db, 'config/x'), { a: 1 }), /Failed to fetch/);
});

test('a Firestore refusal that is not the limit stays an error', async () => {
  const { w, f, site } = await setup();
  await site.suspect(Object.assign(new Error('x'), { code: 'unavailable' }));
  assert.deepEqual([w.trips, site.onCopy], [0, false]);
  await assert.rejects(f.updateDoc(sdk.doc(db, 'students/a'), { bad: undefined }).then(() => { throw new Error('mirrored'); }), /mirrored/);
});

test('reading when Firestore goes silent continues on the copy', async () => {
  const { w, f } = await setup({ hang: true });
  w.limitUsedUp = true;
  const t = Date.now();
  const [doc, count] = await Promise.all([f.getDoc(sdk.doc(db, 'students/a')), f.getCountFromServer(sdk.collection(db, 'students'))]);
  console.log(`first page to notice waited ${Date.now() - t} ms`);
  assert.deepEqual([doc.exists(), doc.data().name, count.data().count, w.trips], [true, 'A', 1, 1]);
  const again = Date.now();
  await f.getDoc(sdk.doc(db, 'students/a'));
  assert.ok(Date.now() - again < 200, 'everything after that is immediate');
});

test('open lists move to the copy, follow changes, and move back', async () => {
  const { w, f, site } = await setup();
  const seen = [];
  const stop = f.onSnapshot(f.query(sdk.collection(db, 'students'), f.limit(5)), (s) => seen.push(s.from ?? s.docs.map((d) => d.data().name)));
  await until(() => seen.length === 1, 'first answer');
  w.limitUsedUp = true;
  await site.suspect(quota());
  await until(() => seen.length === 2, 'answer from the copy');
  await f.updateDoc(sdk.doc(db, 'students/a'), { name: 'B' });
  await until(() => seen.length === 3, 'change shown right after saving');
  w.limitUsedUp = false;
  await w.pg.exec(`delete from public.site_outbox; update public.site_state set mode='firebase'`);
  await site.refresh();
  await until(() => seen.length === 4, 'back on Firestore');
  assert.deepEqual(seen, ['firestore', ['A'], ['B'], 'firestore']);
  stop();
  await sleep(20);
  assert.equal(w.watching, 0, 'nothing left open');
});

test('a page still on the copy after the return saves on Firestore', async () => {
  const { w, f, site } = await setup({ mode: 'supabase' });
  await w.pg.exec(`update public.site_state set mode='firebase'`);
  await f.setDoc(sdk.doc(db, 'students/a'), { z: 1 }, { merge: true });
  assert.deepEqual([w.saved.length, site.onCopy], [1, false]);
});

test('batches, transactions and paging on the copy', async () => {
  const { w, f, copy } = await setup({ mode: 'supabase' });
  const batch = f.writeBatch(db);
  for (let i = 0; i < 5; i++) batch.set(sdk.doc(db, `serviceRequests_1/r${i}`), { studentId: 'a', createdAt: new sdk.Timestamp(1000 + i, 0), data: { email: i ? 'q' : 'a@x' } });
  await batch.commit();
  assert.throws(() => batch.delete(sdk.doc(db, 'students/a')));
  await f.runTransaction(db, async (tx) => { const s = await tx.get(sdk.doc(db, 'students/a')); tx.update(s.ref, { copyOf: s.data().name }); });
  assert.equal((await copy('students/a')).copyOf, 'A');
  const coll = sdk.collection(db, 'serviceRequests_1');
  const p1 = await f.getDocs(f.query(coll, f.orderBy('createdAt', 'desc'), f.limit(2)));
  const p2 = await f.getDocs(f.query(coll, f.orderBy('createdAt', 'desc'), f.startAfter(p1.docs[1]), f.limit(2)));
  const byId = await f.getDocs(f.query(coll, f.orderBy(f.documentId()), f.startAfter(p2.docs[0]), f.limit(2)));
  const either = await f.getDocs(f.query(coll, f.or(f.where('studentId', 'in', ['none']), f.where('data.email', '==', 'a@x'))));
  assert.deepEqual([p1, p2, byId, either].map((s) => s.docs.map((d) => d.id)), [['r4', 'r3'], ['r2', 'r1'], ['r3', 'r4'], ['r0']]);
  await f.deleteDoc(p1.docs[0].ref);
  assert.equal((await f.getDoc(p1.docs[0].ref)).exists(), false);
  assert.equal(w.saved.length, 0);
});
