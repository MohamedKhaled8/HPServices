// Finishing a first copy that was cut short, against Google's Firestore emulator and an in-memory Postgres.
// Run: FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 PGLITE_DIR=<folder with @electric-sql/pglite> node --import tsx --test supabase/tests/finishCopy.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { copyEverything, finishFirstCopy, fromFirestore, replay, syncCopy, ReadBudget } from '../../api/_siteDatabase.ts';

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'only against the emulator');
const from = createRequire(`${process.env.PGLITE_DIR}/x.js`);
const { PGlite } = await import(pathToFileURL(from.resolve('@electric-sql/pglite')).href);
const db = getFirestore(initializeApp({ projectId: `demo-${Date.now()}` }));
const pg = new PGlite();
await pg.exec('create role authenticator noinherit; create role anon; create role authenticated; create role service_role bypassrls;');
await pg.exec(fs.readFileSync(new URL('../migrations/20261224_site_fallback.sql', import.meta.url), 'utf8'));

/** The few supabase-js calls the server makes, on the in-memory Postgres. */
const sb: any = {
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    const k = Object.keys(args);
    try {
      const r = await pg.query(`select public.${fn}(${k.map((n, i) => `${n} => $${i + 1}`).join(',')}) r`, k.map((n) => (typeof args[n] === 'object' ? JSON.stringify(args[n]) : args[n])));
      return { data: (r.rows[0] as any).r, error: null };
    } catch (e: any) { return { data: null, error: { message: e.message } }; }
  },
  from: (t: string) => {
    let verb = 'select', cols = '*', head = false, one = false, tail = ''; const cond: string[] = [], sets: string[] = [], v: unknown[] = [];
    const p = (x: unknown) => { v.push(x); return `$${v.length}`; };
    const q: any = {
      select: (c: string, o?: any) => { cols = c; head = !!o?.head; return q; },
      update: (o: any) => { verb = 'update'; for (const [k, x] of Object.entries(o)) sets.push(`${k} = ${p(x)}`); return q; },
      delete: () => { verb = 'delete'; return q; },
      eq: (c: string, x: unknown) => { cond.push(`${c} = ${p(x)}`); return q; }, gt: (c: string, x: unknown) => { cond.push(`${c} > ${p(x)}`); return q; },
      in: (c: string, x: unknown[]) => { cond.push(`${c} = any(${p(x)})`); return q; },
      order: (c: string) => { tail += ` order by ${c}`; return q; }, limit: (n: number) => { tail += ` limit ${n}`; return q; }, single: () => { one = true; return q; },
      then: async (ok: any, no: any) => {
        try {
          const w = cond.length ? ` where ${cond.join(' and ')}` : '';
          const r = await pg.query(verb === 'select' ? `select ${head ? 'count(*)::int n' : cols} from public.${t}${w}${head ? '' : tail}` : verb === 'update' ? `update public.${t} set ${sets.join(', ')}${w}` : `delete from public.${t}${w}`, v);
          ok(head ? { count: (r.rows[0] as any).n, error: null } : { data: one ? r.rows[0] : r.rows, error: null });
        } catch (e: any) { ok({ data: null, count: null, error: { message: e.message } }); }
      },
    };
    return q;
  },
};
const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
async function differences(): Promise<string[]> {
  const cols = [...(await db.listCollections())];
  for (const d of await db.collection('assignments').listDocuments()) cols.push(...(await d.listCollections()));
  const real = new Map<string, string>();
  for (const c of cols) for (const d of (await c.get()).docs) { const { password, ...x } = fromFirestore(d.data()) as any; real.set(d.ref.path, JSON.stringify(sorted(x))); }
  const out: string[] = [];
  const rows = (await pg.query('select path, data from public.site_docs')).rows as any[];
  for (const r of rows) { if (real.get(r.path) !== JSON.stringify(sorted(r.data))) out.push(r.path); real.delete(r.path); }
  return [...out, ...real.keys()];
}
const state = async () => (await pg.query('select mode, reason from public.site_state')).rows[0] as any;
const allowNow = () => pg.query(`update public.site_state set checked_at = 'epoch'`);
const soon = () => Date.now() + 45_000;

// ── the site's real sizes ──
const old = Timestamp.fromMillis(Date.now() - 40 * 86400_000);
const sizes: [string, number, (i: number) => any][] = [
  ['admins', 1, () => ({ isAdmin: true })], ['config', 14, (i) => ({ v: i })], ['configs', 1, () => ({ a: 1 })], ['metadata', 4, (i) => ({ i })], ['chatbot_unanswered', 5, (i) => ({ q: i })],
  ['digitalTransformationCodes', 305, () => ({ updatedAt: old })], ['distribution_batches', 197, () => ({ createdAt: old })], ['electronicPaymentCodes', 104, () => ({ updatedAt: old })],
  ['students', 3130, (i) => ({ fullName: `طالب ${i}`, password: 'secret', updatedAt: old })],
  ...([[1, 3034], [2, 2], [3, 53], [4, 118], [5, 674], [6, 55], [7, 427], [8, 139], [9, 200], [10, 471], [11, 166], [12, 3]] as const).map(([s, n]) => [`serviceRequests_${s}`, n, (i: number) => ({ studentId: `s${i}`, status: 'pending', createdAt: old, updatedAt: old })] as [string, number, (i: number) => any]),
  ['assignments/track1/files', 1977, (i) => ({ name: `f${i}`, uploadedAt: old })], ['assignments/track1/folders', 27, () => ({ createdAt: old, subfoldersCount: 0 })],
  ['assignments/track2/files', 1143, (i) => ({ name: `f${i}`, uploadedAt: old })], ['assignments/track2/folders', 41, () => ({ createdAt: old })],
  ['assignments/track3/files', 1531, (i) => ({ name: `f${i}`, uploadedAt: old })], ['assignments/track3/folders', 30, () => ({ createdAt: old })], ['assignments/unified130/files', 30, () => ({ uploadedAt: old })],
];
const auto: Record<string, string[]> = {};
{
  const w = db.bulkWriter({ throttling: false });
  for (const [c, n, make] of sizes) for (let i = 0; i < n; i++) { const r = c === 'students' ? db.doc(`students/s${i}`) : db.collection(c).doc(); (auto[c] ??= []).push(r.id); void w.set(r, make(i)); }
  await w.close();
}
const roots = await db.listCollections();
await copyEverything(sb, { listCollections: async () => roots } as any);
await pg.exec(`delete from public.site_docs where parent like 'assignments/track3/%' or parent like 'assignments/unified130/%'`);
const copiedAt = new Date();
await pg.query('update public.site_state set copied_at = $1', [copiedAt.toISOString()]);

test('while the limit is used up nothing is read and nothing changes', async () => {
  assert.equal(await finishFirstCopy(sb, soon(), async () => true, () => { throw new Error('read!'); }), 'off');
  assert.equal((await state()).mode, 'off');
});

test('out of time: stays off, keeps what it copied, and is charged only what it read', async () => {
  await allowNow();
  assert.equal(await finishFirstCopy(sb, Date.now() - 1, async () => false, () => db), 'off');
  const s = await state(); const note = JSON.parse(s.reason);
  assert.equal(s.mode, 'off'); assert.match(note.result, /out of time/); assert.ok(note.reads < 1500, String(note.reads));
});

test('finishes what is missing and changed, then turns the switch on', async () => {
  await pg.exec(`update public.site_state set reason = ''`);
  const now = FieldValue.serverTimestamp(); const r1 = auto['serviceRequests_1'];
  await db.doc(`serviceRequests_1/${r1[7]}`).update({ status: 'completed', updatedAt: now });
  await db.doc(`serviceRequests_1/${r1[1500]}`).delete();
  await db.doc(`assignments/track1/files/${auto['assignments/track1/files'][900]}`).delete();
  await db.collection('serviceRequests_5').add({ studentId: 's42', status: 'pending', createdAt: now, updatedAt: now });
  await db.doc('students/s42').update({ requestServiceIds: FieldValue.arrayUnion('5') });
  await db.doc('students/s77').update({ requestIndexCheckedAt: Date.now(), requestServiceIds: [] });
  await db.doc(`assignments/track1/folders/${auto['assignments/track1/folders'][3]}`).update({ subfoldersCount: FieldValue.increment(1) });
  await db.collection('assignments/track2/files').add({ name: 'new', uploadedAt: now });
  await allowNow();
  const t = Date.now();
  assert.equal(await finishFirstCopy(sb, soon(), async () => false, () => db), 'firebase');
  const s = await state(); const reads = Number(/(\d+) reads/.exec(s.reason)![1]);
  console.log(`finished in ${Date.now() - t} ms with ${reads} reads`);
  assert.ok(reads < 2500, `${reads} reads`);
  assert.deepEqual(await differences(), []);
});

test('the daily check afterwards is cheap', async () => {
  const b = new ReadBudget(2000, soon());
  assert.deepEqual(await syncCopy(sb, db, new Date(Date.now() - 1000), b), []);
  console.log(`daily check: ${b.used} reads`);
  assert.ok(b.used < 500);
});

test('a night on Supabase: every change is on Firestore after the return', async () => {
  await pg.exec(`update public.site_state set mode = 'supabase'`);
  const live = (rid: string, ops: unknown[]) => pg.transaction(async (tx: any) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ iss: 'https://securetoken.google.com/hpservices-29a44', sub: auto.admins[0] })]);
    const r = (await tx.query(`select public.site_write($1, $2, 'live') r`, [JSON.stringify(ops), rid])).rows[0].r;
    assert.equal(r.ok, true);
  });
  const r5 = auto['serviceRequests_5'];
  for (let i = 0; i < 230; i++) await live(`n${i}`, [
    { t: 'set', p: `serviceRequests_5/night${i}`, d: { studentId: `s${i}`, status: 'pending', createdAt: { __op: 'now' }, data: { name: `ليلي ${i}`, list: [1, { a: null }] } } },
    { t: 'update', p: `students/s${i}`, d: { requestServiceIds: { __op: 'union', v: ['5'] }, visits: { __op: 'inc', n: 1 }, 'address.city': 'القاهرة' } },
  ]);
  await live('n0', [{ t: 'update', p: 'students/s0', d: { visits: { __op: 'inc', n: 1 } } }]); // sent twice, counts once
  await live('d1', [{ t: 'delete', p: `serviceRequests_5/${r5[3]}` }, { t: 'merge', p: 'config/new', d: { on: true } }]);
  assert.equal(await sb.rpc('site_switch', { p_mode: 'firebase' }).then((r: any) => r.data), 'supabase', 'refuses to go back while changes wait');
  const t = Date.now();
  assert.equal(await replay(sb, db, soon()), true);
  console.log(`231 changes written back in ${Date.now() - t} ms`);
  assert.equal(await sb.rpc('site_switch', { p_mode: 'firebase' }).then((r: any) => r.data), 'firebase');
  assert.equal((await db.doc('students/s0').get()).data()!.visits, 1);
  assert.deepEqual((await differences()).filter((x) => x !== 'metadata/site_replay'), []);
});

test('failing again and again cannot use up the day', async () => {
  await pg.exec(`update public.site_state set mode = 'off', reason = ''`);
  let runs = 0;
  const broken: any = { listCollections: async () => { runs++; throw new Error('killed'); } };
  // A run that is cut off never gives its allowance back.
  await pg.query('update public.site_state set reason = $1', [JSON.stringify({ day: new Date(Date.now() - 8 * 3600_000).toISOString().slice(0, 10), reads: 3001, result: 'running' })]);
  await allowNow(); await finishFirstCopy(sb, soon(), async () => false, () => broken);
  assert.equal(runs, 0);
  await pg.exec(`update public.site_state set reason = ''`);
  await allowNow(); await finishFirstCopy(sb, soon(), async () => false, () => broken); await finishFirstCopy(sb, soon(), async () => false, () => broken);
  assert.equal(runs, 1, 'and not twice within ten minutes');
  assert.equal((await state()).mode, 'off');
});
