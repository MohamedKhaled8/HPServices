import { auth } from '../../../config/firebase.ts';
import { toErrorMessage } from '../../../utils/errorMessage.ts';
import { FINAL_REVIEW_SERVICE_ID } from '../domain/constants.ts';
import type { VideoPlaybackAuthorization } from '../domain/types.ts';
import type { FinalReviewCatalogSnapshot } from '../domain/catalogSnapshot.ts';

async function postAccessAction<T>(body: Record<string, unknown>): Promise<T | null> {
  try {
    const currentUser = auth.currentUser;
    const idToken = currentUser ? await currentUser.getIdToken().catch(() => '') : '';
    const response = await fetch('/api/finalReviewVideoAccess', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** The video list from the server (Firestore, or its backup when Firestore is unavailable). */
export async function fetchFinalReviewCatalogFromServer(): Promise<FinalReviewCatalogSnapshot | null> {
  const data = await postAccessAction<FinalReviewCatalogSnapshot>({ action: 'catalog' });
  return data && Array.isArray(data.items) ? { items: data.items, folders: data.folders || [] } : null;
}

/** Whether the server's backup lists the signed-in student as an approved subscriber. */
export async function fetchFinalReviewSubscriptionFromServer(): Promise<boolean> {
  const data = await postAccessAction<{ isApprovedSubscriber?: boolean }>({ action: 'status' });
  return Boolean(data?.isApprovedSubscriber);
}

/**
 * Admin only. Updates the subscription backup for these students, or with no ids fills it
 * once from every approved request. Failures are ignored: Firestore stays the source of truth.
 */
export function syncFinalReviewEntitlements(studentIds?: Array<string | undefined>): void {
  const ids = (studentIds || []).filter((id): id is string => Boolean(id));
  if (studentIds && ids.length === 0) return;
  void postAccessAction({ action: 'syncEntitlements', ...(studentIds ? { studentIds: ids } : {}) });
}

export async function requestFinalReviewVideoPlayback(
  videoId: string,
  signal?: AbortSignal
): Promise<VideoPlaybackAuthorization> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      authorized: false,
      reason: 'لا يوجد اتصال بالإنترنت. تحقق من الشبكة ثم أعد المحاولة.',
    };
  }

  const currentUser = auth.currentUser;
  const idToken = currentUser ? await currentUser.getIdToken().catch(() => '') : '';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }

  const response = await fetch('/api/finalReviewVideoAccess', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      videoId,
      serviceId: FINAL_REVIEW_SERVICE_ID,
    }),
    signal,
  });

  const data = (await response.json().catch(() => ({}))) as VideoPlaybackAuthorization & {
    error?: unknown;
    detail?: unknown;
  };

  if (!response.ok || !data?.authorized || !data?.streamUrl) {
    if (data?.detail) {
      console.warn('[finalReviewVideoAccess] Server diagnostic:', data.detail);
    }
    return {
      authorized: false,
      reason: toErrorMessage(
        data?.reason ?? data?.error,
        'غير مصرح لك بمشاهدة هذا الفيديو. تأكد من الاشتراك والموافقة على خدمة المراجعة النهائية.'
      ),
    };
  }

  return data;
}
