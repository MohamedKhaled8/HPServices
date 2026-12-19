import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateFinalReviewVideoAccess,
  filterPublishedFinalReviewVideos,
  getLockedVideoOverlayMessage,
  isFinalReviewServiceScope,
  applyServerEntitlement,
} from './accessPolicy.ts';
import {
  FINAL_REVIEW_AWAITING_APPROVAL_MESSAGE,
  FINAL_REVIEW_LOCKED_MESSAGE,
  FINAL_REVIEW_SERVICE_ID,
  FINAL_REVIEW_SERVICE_KEY,
} from './constants.ts';
import type { ServiceRequest } from '../../../types/index.ts';
import type { FinalReviewVideoCatalogItem } from './types.ts';

function makeRequest(serviceId: string, status: ServiceRequest['status']): ServiceRequest {
  return {
    id: `req_${serviceId}_${status}`,
    studentId: 'student_1',
    serviceId,
    data: {},
    documents: [],
    status,
  };
}

test('isFinalReviewServiceScope: accepts only serviceId 8 or final_review', () => {
  assert.equal(isFinalReviewServiceScope('8'), true);
  assert.equal(isFinalReviewServiceScope('final_review'), true);
  assert.equal(isFinalReviewServiceScope('5'), false);
  assert.equal(isFinalReviewServiceScope('assignments'), false);
  assert.equal(isFinalReviewServiceScope(''), false);
});

test('evaluateFinalReviewVideoAccess: locks non-final-review services even for approved students', () => {
  const res = evaluateFinalReviewVideoAccess({
    serviceId: '5',
    isAuthenticated: true,
    isAdmin: false,
    serviceRequests: [makeRequest('8', 'completed'), makeRequest('5', 'completed')],
  });
  assert.equal(res.isUnlocked, false);
  assert.equal(res.reason, 'wrong_service');
});

test('evaluateFinalReviewVideoAccess: locks unsubscribed student with locked message', () => {
  const res = evaluateFinalReviewVideoAccess({
    serviceId: FINAL_REVIEW_SERVICE_ID,
    isAuthenticated: true,
    isAdmin: false,
    serviceRequests: [makeRequest('3', 'completed')],
  });
  assert.equal(res.isUnlocked, false);
  assert.equal(res.hasSubscription, false);
  assert.equal(res.reason, 'not_subscribed');
  assert.equal(getLockedVideoOverlayMessage(res), FINAL_REVIEW_LOCKED_MESSAGE);
});

test('evaluateFinalReviewVideoAccess: locks subscribed student awaiting admin approval', () => {
  for (const pendingStatus of ['pending', 'submitted', 'receipt_sent', 'rejected'] as const) {
    const res = evaluateFinalReviewVideoAccess({
      serviceId: FINAL_REVIEW_SERVICE_ID,
      isAuthenticated: true,
      isAdmin: false,
      serviceRequests: [makeRequest('8', pendingStatus)],
    });
    assert.equal(res.isUnlocked, false);
    assert.equal(res.hasSubscription, true);
    assert.equal(res.isApproved, false);
    assert.equal(res.reason, 'awaiting_approval');
    assert.equal(getLockedVideoOverlayMessage(res), FINAL_REVIEW_AWAITING_APPROVAL_MESSAGE);
  }
});

test('evaluateFinalReviewVideoAccess: unlocks ONLY when subscribed to service 8 AND approved (completed)', () => {
  const res = evaluateFinalReviewVideoAccess({
    serviceId: FINAL_REVIEW_SERVICE_ID,
    isAuthenticated: true,
    isAdmin: false,
    serviceRequests: [makeRequest('8', 'completed')],
  });
  assert.equal(res.isUnlocked, true);
  assert.equal(res.hasSubscription, true);
  assert.equal(res.isApproved, true);
  assert.equal(res.reason, 'unlocked_approved');
});

test('evaluateFinalReviewVideoAccess: unlocks for Admin', () => {
  const res = evaluateFinalReviewVideoAccess({
    serviceId: FINAL_REVIEW_SERVICE_ID,
    isAuthenticated: true,
    isAdmin: true,
    serviceRequests: [],
  });
  assert.equal(res.isUnlocked, true);
  assert.equal(res.reason, 'unlocked_admin');
});

test('filterPublishedFinalReviewVideos: keeps only published serviceId 8 items', () => {
  const items: FinalReviewVideoCatalogItem[] = [
    {
      id: 'v1',
      serviceId: FINAL_REVIEW_SERVICE_ID,
      serviceKey: FINAL_REVIEW_SERVICE_KEY,
      title: 'Published',
      description: '',
      fileName: 'a.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 100,
      folderName: 'فيديوز',
      order: 1,
      isPublished: true,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      createdBy: 'admin',
    },
    {
      id: 'v2',
      serviceId: FINAL_REVIEW_SERVICE_ID,
      serviceKey: FINAL_REVIEW_SERVICE_KEY,
      title: 'Hidden',
      description: '',
      fileName: 'b.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 100,
      folderName: 'فيديوز',
      order: 2,
      isPublished: false,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      createdBy: 'admin',
    },
  ];
  const filtered = filterPublishedFinalReviewVideos(items);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'v1');
});

test('applyServerEntitlement: a server-confirmed subscription unlocks a student whose requests did not load', () => {
  const locked = evaluateFinalReviewVideoAccess({
    serviceId: FINAL_REVIEW_SERVICE_ID,
    isAuthenticated: true,
    isAdmin: false,
    serviceRequests: [],
  });
  assert.equal(locked.isUnlocked, false);

  const unlocked = applyServerEntitlement(locked, true);
  assert.equal(unlocked.isUnlocked, true);
  assert.equal(unlocked.reason, 'unlocked_approved');

  // No confirmation, or not logged in: unchanged.
  assert.equal(applyServerEntitlement(locked, false), locked);
  const anonymous = evaluateFinalReviewVideoAccess({
    serviceId: FINAL_REVIEW_SERVICE_ID,
    isAuthenticated: false,
    isAdmin: false,
    serviceRequests: [],
  });
  assert.equal(applyServerEntitlement(anonymous, true), anonymous);
});
