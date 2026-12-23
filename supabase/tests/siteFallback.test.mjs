// Checks 20261224_site_fallback.sql on a throwaway in-memory Postgres.
// Run: node --test supabase/tests/siteFallback.test.mjs   (needs: npm i --no-save @electric-sql/pglite)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const from = process.env.PGLITE_DIR ? createRequire(`${process.env.PGLITE_DIR}/x.js`) : createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(from.resolve('@electric-sql/pglite')).href);
const sql = fs.readFileSync(new URL('../migrations/20261224_site_fallback.sql', import.meta.url), 'utf8');

const ISS = 'https://securetoken.google.com/hpservices-29a44';
const student = (uid, email = `${uid}@x.com`) => ({ iss: ISS, sub: uid, email });
const SERVER = { role: 'service_role' };

async function site(mode = 'supabase') {
  const db = new PGlite();
  await db.exec('create role authenticator noinherit; create role anon; create role authenticated; create role service_role bypassrls;');
  await db.exec(sql);
  await db.exec(sql); // running it twice must be safe
  let rid = 0;
  const call = async (claims, fn, args) => {
    const role = claims?.role === 'service_role' ? 'service_role' : 'anon';
    return db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [claims ? JSON.stringify(claims) : '']);
      await tx.exec(`set local role ${role}`);
      const marks = args.map((_, i) => `$${i + 1}`).join(',');
      return (await tx.query(`select public.${fn}(${marks}) as r`, args)).rows[0].r;
    });
  };
  const api = {
    db,
    call,
    read: async (who, ...qs) => (await call(who, 'site_read', [JSON.stringify(qs)])).results,
    write: (who, ops, kind = 'live', id) => call(who, 'site_write', [JSON.stringify(ops), id ?? `r${++rid}`, kind]),
    copy: (docs) => call(SERVER, 'site_copy', [JSON.stringify(docs)]),
    switchTo: (m) => call(SERVER, 'site_switch', [m, 'test']),
  };
  await api.copy([{ p: 'admins/boss', d: { isAdmin: true } }]);
  await api.switchTo(mode);
  return api;
}
const ids = (r) => r.docs.map((d) => d.p.split('/').pop());
const ADMIN = student('boss');
const denied = (p) => assert.rejects(p, /permission-denied/);

test('a student can only read and change what belongs to them', async () => {
  const s = await site();
  await s.copy([
    { p: 'students/a', d: { name: 'A', email: 'a@x.com', password: 'secret' } },
    { p: 'students/b', d: { name: 'B', email: 'b@x.com' } },
    { p: 'serviceRequests_7/1', d: { studentId: 'a', status: 'pending' } },
    { p: 'serviceRequests_7/2', d: { studentId: 'b', status: 'pending' } },
    { p: 'digitalTransformationCodes/c1', d: { requestId: '1', code: '11' } },
    { p: 'digitalTransformationCodes/c2', d: { requestId: '2', code: '22' } },
    { p: 'finalReviewVideoSources/v', d: { url: 'x' } },
  ]);
  const a = student('a');
  const [own, other, list, reqs, codes, sources, admins] = await s.read(a,
    { path: 'students/a' }, { path: 'students/b' }, { parent: 'students' }, { parent: 'serviceRequests_7' },
    { parent: 'digitalTransformationCodes', where: [{ f: 'requestId', o: 'in', v: ['1', '2'] }] },
    { parent: 'finalReviewVideoSources' }, { parent: 'admins' });
  assert.deepEqual(ids(own), ['a']);
  assert.equal(own.docs[0].d.password, undefined, 'passwords are never kept');
  assert.deepEqual([ids(other), ids(list), ids(reqs), ids(codes), ids(sources), ids(admins)], [[], ['a'], ['1'], ['c1'], [], []]);

  await s.write(a, [{ t: 'merge', p: 'students/a', d: { city: 'Cairo' } }]);
  await denied(s.write(a, [{ t: 'merge', p: 'students/b', d: { city: 'x' } }]));
  await denied(s.write(a, [{ t: 'merge', p: 'serviceRequests_7/2', d: { studentId: 'a' } }]));
  await denied(s.write(a, [{ t: 'delete', p: 'serviceRequests_7/1' }]));
  await denied(s.write(a, [{ t: 'set', p: 'admins/a', d: { isAdmin: true } }]));
  await denied(s.write(ADMIN, [{ t: 'set', p: 'admins/a', d: { isAdmin: true } }]));
  await denied(s.write(null, [{ t: 'merge', p: 'config/x', d: { a: 1 } }]));
  await denied(s.write({ iss: 'https://evil', sub: 'boss' }, [{ t: 'merge', p: 'config/x', d: { a: 1 } }]));
  assert.equal((await s.read(ADMIN, { parent: 'students', count: 1 }))[0].count, 2);
});

test('tables and server-only functions are closed to the browser', async () => {
  const s = await site();
  await assert.rejects(s.call(student('a'), 'site_switch', ['firebase', '']), /permission denied/);
  await assert.rejects(s.call(student('a'), 'site_copy', ['[]']), /permission denied/);
  await assert.rejects(s.db.transaction(async (tx) => { await tx.exec('set local role anon'); await tx.query('select * from public.site_docs'); }), /permission denied/);
});

test('before sign-in, a lookup gives the email only', async () => {
  const s = await site();
  await s.copy([{ p: 'students/a', d: { nationalID: '299', email: 'a@x.com', fullNameArabic: 'سر' } }]);
  const [hit, list, byId] = await s.read(null,
    { parent: 'students', where: [{ f: 'nationalID', o: '==', v: '299' }], limit: 1 }, { parent: 'students', limit: 50 }, { path: 'students/a' });
  assert.deepEqual(hit.docs, [{ p: 'students/a', d: { email: 'a@x.com' } }]);
  assert.deepEqual([list.docs, byId.docs], [[], []]);
});

test('writes behave like Firestore', async () => {
  const s = await site();
  const get = async (p) => (await s.read(ADMIN, { path: p }))[0].docs[0]?.d;
  await s.write(ADMIN, [{ t: 'set', p: 'config/x', d: { a: { b: 1, c: 2 }, list: ['q'], n: 1, at: { __op: 'now' }, empty: {} } }]);
  await s.write(ADMIN, [{ t: 'merge', p: 'config/x', d: { a: { b: 5 }, list: { __op: 'union', v: ['q', 'w'] }, n: { __op: 'inc', n: 2 } } }]);
  let d = await get('config/x');
  assert.deepEqual([d.a, d.list, d.n, d.empty], [{ b: 5, c: 2 }, ['q', 'w'], 3, {}]);
  assert.ok(Math.abs(d.at.__ts / 1000 - Date.now()) < 60000);
  await s.write(ADMIN, [{ t: 'update', p: 'config/x', d: { 'a.b': 9, 'z.y': 1, list: { __op: 'remove', v: ['q'] }, n: { __op: 'delete' } } }]);
  d = await get('config/x');
  assert.deepEqual([d.a, d.z, d.list, 'n' in d], [{ b: 9, c: 2 }, { y: 1 }, ['w'], false]);
  await s.write(ADMIN, [{ t: 'update', p: 'config/x', d: { a: { only: 1 } } }]);
  assert.deepEqual((await get('config/x')).a, { only: 1 }, 'update replaces a whole map');
  await s.write(ADMIN, [{ t: 'set', p: 'config/x', d: { fresh: true } }]);
  assert.deepEqual(await get('config/x'), { fresh: true });
  await assert.rejects(s.write(ADMIN, [{ t: 'update', p: 'config/none', d: { a: 1 } }]), /not-found/);
  // All or nothing.
  await assert.rejects(s.write(ADMIN, [{ t: 'delete', p: 'config/x' }, { t: 'update', p: 'config/none', d: {} }]), /not-found/);
  assert.deepEqual(await get('config/x'), { fresh: true });
  await s.write(ADMIN, [{ t: 'delete', p: 'config/x' }]);
  assert.equal(await get('config/x'), undefined);
});

test('the same send twice counts once', async () => {
  const s = await site();
  const op = [{ t: 'merge', p: 'metadata/requests_stats', d: { total: { __op: 'inc', n: 1 } } }];
  await s.write(student('a'), op, 'live', 'same');
  await s.write(student('a'), op, 'live', 'same');
  assert.equal((await s.read(ADMIN, { path: 'metadata/requests_stats' }))[0].docs[0].d.total, 1);
  assert.equal((await s.db.query('select count(*)::int n from public.site_outbox')).rows[0].n, 1);
});

test('queries: order, pages, filters, unchanged answers', async () => {
  const s = await site();
  const ts = (n) => ({ __ts: 1700000000000000 + n });
  await s.copy([
    { p: 'serviceRequests_1/a', d: { studentId: 'u', status: 'pending', createdAt: ts(1), k: ['x', 'y'], data: { email: 'e@x' } } },
    { p: 'serviceRequests_1/b', d: { studentId: 'u', status: 'completed', createdAt: ts(3), k: ['y'] } },
    { p: 'serviceRequests_1/c', d: { studentId: 'v', status: '', createdAt: '2026-01-01', n: 14 } },
    { p: 'serviceRequests_1/d', d: { studentId: 'v', createdAt: ts(3) } },
    { p: 'serviceRequests_1/e', d: { studentId: 'w', status: null } },
    { p: 'serviceRequests_10/z', d: { studentId: 'u', createdAt: ts(9) } },
  ]);
  const P = 'serviceRequests_1', desc = [['createdAt', 'desc']];
  const q = async (x) => ids((await s.read(ADMIN, { parent: P, ...x }))[0]);
  assert.deepEqual(await q({ order: desc }), ['c', 'd', 'b', 'a'], 'text before dates, no date left out');
  assert.deepEqual(await q({ order: desc, limit: 2, after: { v: '2026-01-01', id: 'c' } }), ['d', 'b']);
  assert.deepEqual(await q({ order: desc, after: { v: ts(3), id: 'd' } }), ['b', 'a'], 'same date continues by id');
  assert.deepEqual(await q({ order: [['__name__', 'asc']], after: { id: 'b' }, limit: 2 }), ['c', 'd']);
  assert.deepEqual(await q({ where: [{ f: 'status', o: 'in', v: ['pending', ''] }] }), ['a', 'c']);
  assert.deepEqual(await q({ where: [{ f: 'status', o: '!=', v: null }] }), ['a', 'b', 'c']);
  assert.deepEqual(await q({ where: [{ f: 'k', o: 'array-contains', v: 'x' }] }), ['a']);
  assert.deepEqual(await q({ where: [{ f: 'createdAt', o: '>=', v: ts(2) }] }), ['b', 'd'], 'a date range skips text');
  assert.deepEqual(await q({ where: [{ f: 'status', o: '>=', v: 'pe' }, { f: 'status', o: '<=', v: 'pe\uf8ff' }] }), ['a']);
  assert.deepEqual(await q({ where: [{ f: 'n', o: '==', v: 14 }] }), ['c']);
  assert.deepEqual(await q({ where: [{ or: [{ f: 'studentId', o: 'in', v: ['w'] }, { f: 'data.email', o: '==', v: 'e@x' }] }] }), ['a', 'e']);
  assert.deepEqual(await q({ where: [{ f: 'status', o: '==', v: "x' or true --" }] }), [], 'text is never run as code');
  assert.deepEqual(await q({ where: [{ f: "a'b", o: '==', v: 1 }] }), []);
  const [first] = await s.read(ADMIN, { parent: P });
  const [again] = await s.read(ADMIN, { parent: P, tag: first.tag });
  assert.deepEqual(again, { tag: first.tag, same: true });
  await s.write(ADMIN, [{ t: 'delete', p: `${P}/e` }]);
  assert.equal((await s.read(ADMIN, { parent: P, tag: first.tag }))[0].same, undefined);
});

test('switching: live writes only on Supabase, back only when nothing is waiting', async () => {
  const s = await site('firebase');
  const op = [{ t: 'merge', p: 'students/a', d: { x: 1 } }];
  assert.deepEqual(await s.write(student('a'), op), { mode: 'firebase', ok: false }, 'refused, so the page uses Firestore');
  assert.equal((await s.write(student('a'), op, 'mirror')).ok, true);
  assert.equal(await s.switchTo('supabase'), 'supabase');
  await s.write(student('a'), op);
  assert.equal(await s.switchTo('firebase'), 'supabase', 'a change is still waiting');
  await s.db.exec('delete from public.site_outbox');
  assert.equal(await s.switchTo('firebase'), 'firebase');
  assert.equal(await s.call(SERVER, 'site_claim_check', [600]), true);
  assert.equal(await s.call(SERVER, 'site_claim_check', [600]), false);
});

test('fast with as much data as the site has', async () => {
  const s = await site();
  await s.db.exec(`insert into public.site_docs (path, parent, id, data)
    select 'serviceRequests_'||(1+i%12)||'/r'||i, 'serviceRequests_'||(1+i%12), 'r'||i,
      jsonb_build_object('studentId','s'||(i%3100),'status',case when i%5=0 then 'pending' else 'completed' end,
        'createdAt',jsonb_build_object('__ts',1700000000000000+i),'searchKeywords',jsonb_build_array('k'||i),'pad',(select string_agg(md5((i*j)::text),'') from generate_series(1,110) j))
    from generate_series(1,6000) i;
    insert into public.site_docs (path, parent, id, data)
    select 'students/s'||i,'students','s'||i, jsonb_build_object('email','s'||i||'@x.com','pad',(select string_agg(md5((i*j)::text),'') from generate_series(1,200) j)) from generate_series(1,3100) i;
    analyze public.site_docs;`);
  const time = async (label, who, q) => {
    const t = performance.now(); const [r] = await s.read(who, q); const ms = performance.now() - t;
    console.log(`${label}: ${Math.round(ms)} ms, ${r.docs?.length ?? r.count} entries`); assert.ok(ms < 1500, label);
  };
  await time('newest 50 of a service', ADMIN, { parent: 'serviceRequests_7', order: [['createdAt', 'desc']], limit: 50 });
  await time('search by keyword', ADMIN, { parent: 'serviceRequests_7', where: [{ f: 'searchKeywords', o: 'array-contains', v: 'k6' }] });
  await time("one student's requests", student('s5'), { parent: 'serviceRequests_6', where: [{ f: 'studentId', o: '==', v: 's5' }] });
  await time('50 students', ADMIN, { parent: 'students', order: [['__name__', 'asc']], limit: 50 });
  await time('count students', ADMIN, { parent: 'students', count: 1 });
});

test('every change statement has a condition (the real Supabase refuses one without)', () => {
  const changes = sql.match(/\b(update public\.|delete from public\.)[^;]*;/gi);
  assert.ok(changes.length >= 5);
  assert.deepEqual(changes.filter((c) => !/\bwhere\b/i.test(c)), []);
});
