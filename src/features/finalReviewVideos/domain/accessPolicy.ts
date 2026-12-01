import { FINAL_REVIEW_CATALOG_SERVICE_ID, FINAL_REVIEW_SERVICE_KEY } from './constants.ts';
import type { FinalReviewAccess } from './types.ts';

export interface AccessRequestRef {
  serviceId?: string | null;
  status?: string | null;
}

const APPROVED_STATUSES = new Set(['approved', 'completed']);

export function isFinalReviewService(serviceId: string | null | undefined): boolean {
  const id = String(serviceId || '');
  return id === FINAL_REVIEW_CATALOG_SERVICE_ID || id === FINAL_REVIEW_SERVICE_KEY;
}

/**
 * Playback requires both a Final Review subscription (a request exists)
 * and admin approval. In this app the approved workflow value is `completed`;
 * `approved` is accepted as the same decision.
 */
export function resolveFinalReviewAccess(requests: AccessRequestRef[]): FinalReviewAccess {
  const mine = requests.filter((request) => isFinalReviewService(request.serviceId));
  if (mine.length === 0) return 'none';
  if (mine.some((request) => APPROVED_STATUSES.has(String(request.status || '')))) return 'approved';
  return 'pending';
}

export function canPlayFinalReviewVideo(access: FinalReviewAccess): boolean {
  return access === 'approved';
}
