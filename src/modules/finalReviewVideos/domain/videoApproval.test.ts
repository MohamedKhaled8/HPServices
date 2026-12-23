import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isEnough, planRepair } from '../../../../api/_videoApproval.ts';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-12-23T12:00:00Z');
const yes = (age: number) => ({ isAdmin: false, isApprovedSubscriber: true, updatedAt: now - age });
const no = (age: number) => ({ isAdmin: false, isApprovedSubscriber: false, updatedAt: now - age });

describe('who may watch without asking the main database', () => {
  it('a subscriber on the list, however long ago they were approved', () => {
    assert.equal(isEnough(yes(0), now), true);
    assert.equal(isEnough(yes(200 * DAY), now), true);
  });

  it('nobody else', () => {
    assert.equal(isEnough(null, now), false);
    assert.equal(isEnough(no(0), now), false);
  });

  it('admin rights are asked again after a day', () => {
    assert.equal(isEnough({ isAdmin: true, isApprovedSubscriber: false, updatedAt: now - DAY / 2 }, now), true);
    assert.equal(isEnough({ isAdmin: true, isApprovedSubscriber: false, updatedAt: now - 2 * DAY }, now), false);
  });
});

describe('repairing the list', () => {
  it('adds an approved student who is missing from it', () => {
    assert.deepEqual(planRepair({ a: yes(3 * DAY) }, new Set(['a', 'b']), now), { add: ['b'], check: [] });
  });

  it('confirms before taking off someone without an approved request', () => {
    assert.deepEqual(planRepair({ a: yes(3 * DAY), b: yes(3 * DAY) }, new Set(['a']), now), { add: [], check: ['b'] });
  });

  it('leaves a change from today alone, because the copy may be older', () => {
    assert.deepEqual(planRepair({ approvedToday: yes(1000), cancelledToday: no(1000) }, new Set(['cancelledToday']), now), {
      add: [],
      check: [],
    });
  });

  it('puts back a student approved again after an old "no"', () => {
    assert.deepEqual(planRepair({ a: no(3 * DAY) }, new Set(['a']), now), { add: ['a'], check: [] });
  });

  it('does not touch an admin', () => {
    const admin = { isAdmin: true, isApprovedSubscriber: false, updatedAt: now - 3 * DAY };
    assert.deepEqual(planRepair({ boss: admin }, new Set(['boss']), now), { add: [], check: [] });
  });
});
