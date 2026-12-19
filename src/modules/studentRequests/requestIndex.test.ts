import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRequestWatch, requestWatchKey, servicesWithRequests, REQUEST_INDEX_RESCAN_MS } from './requestIndex.ts';

const NOW = 1_800_000_000_000;

test('a student without an index is scanned across every service', () => {
  assert.deepEqual(planRequestWatch(undefined, NOW), { mode: 'all' });
  assert.deepEqual(planRequestWatch({}, NOW), { mode: 'all' });
  assert.deepEqual(planRequestWatch({ requestServiceIds: ['7'] }, NOW), { mode: 'all' });
  assert.deepEqual(planRequestWatch({ requestIndexCheckedAt: NOW }, NOW), { mode: 'all' });
});

test('an indexed student listens to their own services only', () => {
  assert.deepEqual(
    planRequestWatch({ requestServiceIds: ['7', '3', 7, 'x', '99'], requestIndexCheckedAt: NOW - 1000 }, NOW),
    { mode: 'indexed', serviceIds: ['3', '7'] }
  );
  assert.deepEqual(planRequestWatch({ requestServiceIds: [], requestIndexCheckedAt: NOW }, NOW), { mode: 'indexed', serviceIds: [] });
});

test('the index is rechecked by a full scan once a week', () => {
  const old = { requestServiceIds: ['7'], requestIndexCheckedAt: NOW - REQUEST_INDEX_RESCAN_MS - 1 };
  assert.deepEqual(planRequestWatch(old, NOW), { mode: 'all' });
  const future = { requestServiceIds: ['7'], requestIndexCheckedAt: NOW + REQUEST_INDEX_RESCAN_MS * 2 };
  assert.deepEqual(planRequestWatch(future, NOW), { mode: 'all' });
});

test('the listeners are replaced only when the watched services change', () => {
  assert.equal(requestWatchKey({ mode: 'all' }), 'all');
  assert.equal(requestWatchKey({ mode: 'indexed', serviceIds: ['3', '7'] }), 'indexed:3,7');
  assert.equal(requestWatchKey({ mode: 'indexed', serviceIds: [] }), 'indexed:');
});

test('a scan records the services it found requests in', () => {
  assert.deepEqual(servicesWithRequests([{ serviceId: '7' }, { serviceId: 3 }, { serviceId: '7' }, {}]), ['3', '7']);
  assert.deepEqual(servicesWithRequests([]), []);
});
