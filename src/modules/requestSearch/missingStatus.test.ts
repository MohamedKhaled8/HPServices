import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMissingStatus } from './missingStatus.ts';

type Item = { id: string; status?: string };

const setup = (items: Item[]) => {
  let memory: string[] | null = null;
  const calls = { scans: 0, byId: 0 };
  const missing = (i: Item) => !i.status;
  const run = () =>
    findMissingStatus<Item>({
      countMissing: async () => items.filter(missing).length,
      fetchByIds: async (ids) => { calls.byId += ids.length; return items.filter((i) => ids.includes(i.id)); },
      scanAll: async () => { calls.scans++; return items; },
      idOf: (i) => i.id,
      isMissing: missing,
      remembered: () => memory,
      remember: (ids) => { memory = ids; }
    });
  return { items, calls, run };
};

test('nothing is read when every request has a status', async () => {
  const s = setup([{ id: 'a', status: 'pending' }]);
  assert.deepEqual(await s.run(), []);
  assert.deepEqual(s.calls, { scans: 0, byId: 0 });
});

test('the service is scanned once, then only the broken request is read', async () => {
  const s = setup([{ id: 'a', status: 'pending' }, { id: 'broken' }]);
  for (let i = 0; i < 3; i++) assert.deepEqual((await s.run()).map((x) => x.id), ['broken']);
  assert.deepEqual(s.calls, { scans: 1, byId: 2 });
});

test('it is scanned again when another broken request appears or one is replaced', async () => {
  const s = setup([{ id: 'broken' }]);
  await s.run();
  s.items.push({ id: 'broken2' });
  assert.equal((await s.run()).length, 2);
  s.items[0].status = 'pending';
  s.items.push({ id: 'broken3' });
  assert.deepEqual((await s.run()).map((x) => x.id), ['broken2', 'broken3']);
  assert.equal(s.calls.scans, 3);
});
