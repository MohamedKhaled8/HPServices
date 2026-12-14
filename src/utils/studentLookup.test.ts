import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectMissingStudentIds } from './studentLookup.ts';

test('collectMissingStudentIds: fetches only students not loaded, in flight or known to be missing', () => {
  const loaded = { a: {}, b: {} };
  const skip = [new Set(['c']), new Set(['d'])];
  assert.deepEqual(
    collectMissingStudentIds(['a', 'c', 'd', 'e', 'e', '', undefined, 'f'], loaded, skip),
    ['e', 'f']
  );
});
