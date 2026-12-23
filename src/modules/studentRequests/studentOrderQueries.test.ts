import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupOrderOwners, MAX_ALTERNATIVES } from './studentOrderQueries.ts';

test('one student is asked for once, by id, old id and email', () => {
  const [group, ...rest] = groupOrderOwners([{ id: 'uid1', email: ' Ali@Test.com ', legacyId: 'old1' }]);
  assert.equal(rest.length, 0);
  assert.deepEqual(group.studentIds, ['uid1', 'old1', 'ali@test.com', 'Ali@Test.com']);
  assert.deepEqual(group.emails, ['ali@test.com', 'Ali@Test.com']);
});

test('fifty students fit in few questions, none above the limit and none lost', () => {
  const students = Array.from({ length: 50 }, (_, i) => ({ id: `uid${i}`, email: `s${i}@test.com` }));
  const groups = groupOrderOwners(students);
  assert.equal(groups.length, 5);
  groups.forEach((g) => assert.ok(g.studentIds.length + g.emails.length <= MAX_ALTERNATIVES));
  assert.deepEqual(groups.flatMap((g) => g.students.map((s) => s.id)), students.map((s) => s.id));
});

test('a student without an email is still asked for, and one with nothing is skipped', () => {
  const groups = groupOrderOwners([{ id: 'uid1' }, { id: '', email: '' }]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].studentIds, ['uid1']);
  assert.deepEqual(groups[0].emails, []);
});
