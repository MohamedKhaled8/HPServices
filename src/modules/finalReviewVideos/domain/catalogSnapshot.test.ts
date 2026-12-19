import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCatalogSnapshot, serializeCatalogSnapshot } from './catalogSnapshot.ts';
import type { FinalReviewVideoCatalogItem } from './types.ts';

const item = {
  id: 'v1',
  serviceId: '8',
  serviceKey: 'final_review',
  title: 'الدرس الأول',
  isPublished: true,
} as FinalReviewVideoCatalogItem;

test('catalog snapshot round-trips items and folders', () => {
  const raw = serializeCatalogSnapshot({ items: [item], folders: ['الوحدة 1'] });
  assert.deepEqual(parseCatalogSnapshot(raw), { items: [item], folders: ['الوحدة 1'] });
});

test('catalog snapshot rejects missing or broken data', () => {
  assert.equal(parseCatalogSnapshot(null), null);
  assert.equal(parseCatalogSnapshot('{not json'), null);
  assert.equal(parseCatalogSnapshot('{"items": "x"}'), null);
  assert.deepEqual(parseCatalogSnapshot('{"items": []}'), { items: [], folders: [] });
});
