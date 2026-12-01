import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canPlayFinalReviewVideo, resolveFinalReviewAccess } from './accessPolicy.ts';
import { classifyConnection } from './networkConditions.ts';
import { assertTransition } from './uploadMachine.ts';
import { pickExistingVideosFolder } from '../infrastructure/folderSelection.ts';

test('access stays locked without a Final Review subscription', () => {
  const access = resolveFinalReviewAccess([{ serviceId: '5', status: 'completed' }]);
  assert.equal(access, 'none');
  assert.equal(canPlayFinalReviewVideo(access), false);
});

test('access stays locked while Final Review is awaiting approval', () => {
  const access = resolveFinalReviewAccess([{ serviceId: '8', status: 'pending' }]);
  assert.equal(access, 'pending');
  assert.equal(canPlayFinalReviewVideo(access), false);
});

test('access unlocks only for an approved Final Review subscription', () => {
  assert.equal(resolveFinalReviewAccess([{ serviceId: '8', status: 'completed' }]), 'approved');
  assert.equal(resolveFinalReviewAccess([{ serviceId: 'final_review', status: 'approved' }]), 'approved');
  assert.equal(canPlayFinalReviewVideo('approved'), true);
});

test('weak and offline networks are classified without blocking a healthy link', () => {
  assert.equal(classifyConnection({ onLine: false }), 'offline');
  assert.equal(classifyConnection({ onLine: true, effectiveType: '2g' }), 'weak');
  assert.equal(classifyConnection({ onLine: true, downlinkMbps: 0.4 }), 'weak');
  assert.equal(classifyConnection({ onLine: true, effectiveType: '4g', downlinkMbps: 8 }), 'online');
});

test('upload phases follow the allowed path and reject skips', () => {
  assert.equal(assertTransition('idle', 'checking_folder'), 'checking_folder');
  assert.equal(assertTransition('uploading', 'paused_offline'), 'paused_offline');
  assert.throws(() => assertTransition('idle', 'success'));
});

test('videos folder is reused and never invented per file', () => {
  assert.equal(pickExistingVideosFolder([]), null);
  assert.equal(pickExistingVideosFolder([{ id: 'folder-1', name: 'فيديوز' }])?.id, 'folder-1');
  assert.equal(
    pickExistingVideosFolder([
      { id: 'folder-1', name: 'فيديوز' },
      { id: 'folder-2', name: 'فيديوز' },
    ])?.id,
    'folder-1'
  );
});
