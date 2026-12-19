import type { ServiceRequest } from '../../../types/index.ts';
import {
  FINAL_REVIEW_AWAITING_APPROVAL_MESSAGE,
  FINAL_REVIEW_LOCKED_MESSAGE,
  FINAL_REVIEW_SERVICE_ID,
  FINAL_REVIEW_SERVICE_KEY,
} from './constants.ts';
import type {
  FinalReviewAccessEvaluation,
  FinalReviewVideoCatalogItem,
} from './types.ts';

/**
 * Checks whether a service identifier strictly targets the Final Review service.
 * Accepts canonical service ID `'8'` or domain key `'final_review'`.
 */
export function isFinalReviewServiceScope(serviceId: string | undefined | null): boolean {
  if (!serviceId) return false;
  const normalized = String(serviceId).trim().toLowerCase();
  return normalized === FINAL_REVIEW_SERVICE_ID || normalized === FINAL_REVIEW_SERVICE_KEY;
}

/**
 * Checks whether a workflow status represents Admin approval in HP Services.
 * Primary status in the platform is `'completed'`; `'approved'` is also honored.
 */
export function isApprovedRequestStatus(status: unknown): boolean {
  const normalized = String(status || '').trim().toLowerCase();
  return normalized === 'completed' || normalized === 'approved';
}

export interface EvaluateFinalReviewAccessInput {
  serviceId: string;
  isAuthenticated: boolean;
  isAdmin: boolean;
  serviceRequests: readonly ServiceRequest[];
}

/**
 * Pure domain rule for Final Review video playback access:
 * Videos are unlocked ONLY when:
 * 1) Target scope is strictly Final Review (`serviceId === '8'` or `'final_review'`), AND
 * 2) User is an Admin OR has a Final Review subscription request approved by Admin.
 */
export function evaluateFinalReviewVideoAccess(
  input: EvaluateFinalReviewAccessInput
): FinalReviewAccessEvaluation {
  if (!isFinalReviewServiceScope(input.serviceId)) {
    return {
      isAuthenticated: input.isAuthenticated,
      isAdmin: input.isAdmin,
      hasSubscription: false,
      isApproved: false,
      isUnlocked: false,
      reason: 'wrong_service',
    };
  }

  if (!input.isAuthenticated) {
    return {
      isAuthenticated: false,
      isAdmin: false,
      hasSubscription: false,
      isApproved: false,
      isUnlocked: false,
      reason: 'unauthenticated',
    };
  }

  if (input.isAdmin) {
    return {
      isAuthenticated: true,
      isAdmin: true,
      hasSubscription: true,
      isApproved: true,
      isUnlocked: true,
      reason: 'unlocked_admin',
    };
  }

  const finalReviewRequests = (input.serviceRequests || []).filter(
    (req) => String(req?.serviceId ?? '').trim() === FINAL_REVIEW_SERVICE_ID
  );

  if (finalReviewRequests.length === 0) {
    return {
      isAuthenticated: true,
      isAdmin: false,
      hasSubscription: false,
      isApproved: false,
      isUnlocked: false,
      reason: 'not_subscribed',
    };
  }

  const approvedRequest = finalReviewRequests.find((req) =>
    isApprovedRequestStatus(req.status)
  );

  if (approvedRequest) {
    return {
      isAuthenticated: true,
      isAdmin: false,
      hasSubscription: true,
      isApproved: true,
      isUnlocked: true,
      reason: 'unlocked_approved',
      matchedRequestStatus: approvedRequest.status,
    };
  }

  // User submitted a Final Review subscription request, awaiting admin approval (or rejected)
  const latestRequest = finalReviewRequests[0];
  return {
    isAuthenticated: true,
    isAdmin: false,
    hasSubscription: true,
    isApproved: false,
    isUnlocked: false,
    reason: 'awaiting_approval',
    matchedRequestStatus: latestRequest?.status,
  };
}

/**
 * The student's requests come from Firestore and arrive empty when its quota is used up.
 * A subscription the server confirmed from its backup then unlocks the page; playback
 * itself is still checked by the server on every play.
 */
export function applyServerEntitlement(
  evaluation: FinalReviewAccessEvaluation,
  serverConfirmedApproved: boolean
): FinalReviewAccessEvaluation {
  if (!serverConfirmedApproved || evaluation.isUnlocked || !evaluation.isAuthenticated) return evaluation;
  if (evaluation.reason === 'wrong_service') return evaluation;
  return {
    ...evaluation,
    hasSubscription: true,
    isApproved: true,
    isUnlocked: true,
    reason: 'unlocked_approved',
  };
}

export function getLockedVideoOverlayMessage(
  evaluation: FinalReviewAccessEvaluation
): string {
  if (evaluation.reason === 'awaiting_approval') {
    return FINAL_REVIEW_AWAITING_APPROVAL_MESSAGE;
  }
  return FINAL_REVIEW_LOCKED_MESSAGE;
}

/**
 * Defensive filter ensuring only published Final Review (`serviceId === '8'`) items are surfaced to students.
 */
export function filterPublishedFinalReviewVideos(
  items: readonly FinalReviewVideoCatalogItem[]
): FinalReviewVideoCatalogItem[] {
  return items
    .filter(
      (item) =>
        item &&
        isFinalReviewServiceScope(item.serviceId) &&
        item.serviceKey === FINAL_REVIEW_SERVICE_KEY &&
        item.isPublished !== false
    )
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || b.createdAt.localeCompare(a.createdAt));
}

/**
 * Per-video playback check:
 * - Must belong to Final Review (`serviceId === '8'` or `'final_review'`).
 * - If `video.isPublic === true`, anyone can play it (subscribed or not).
 * - Otherwise, requires service-level unlock (admin or approved subscriber).
 */
export function canPlayFinalReviewCatalogVideo(
  video: Pick<FinalReviewVideoCatalogItem, 'serviceId' | 'isPublic'>,
  access: Pick<FinalReviewAccessEvaluation, 'isUnlocked'>
): boolean {
  if (!isFinalReviewServiceScope(video.serviceId)) return false;
  if (video.isPublic === true) return true;
  return access.isUnlocked;
}
