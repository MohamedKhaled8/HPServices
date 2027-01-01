import { auth } from '../../../config/firebase.ts';
import { toErrorMessage } from '../../../utils/errorMessage.ts';
import { isApprovedRequestStatus } from '../domain/accessPolicy.ts';
import { FINAL_REVIEW_SERVICE_ID } from '../domain/constants.ts';
import type { VideoPlaybackAuthorization } from '../domain/types.ts';
import type { FinalReviewCatalogSnapshot } from '../domain/catalogSnapshot.ts';
import { GOOGLE_VIDEO_PATH, isGoogleVideoWorkerReady } from './googleVideoWorker.ts';

async function sendAccessAction(body: Record<string, unknown>): Promise<Response> {
  // Right after the page opens the saved login may not be ready yet. The public list does not need it.
  if (body.action !== 'catalog') await auth.authStateReady();
  const currentUser = auth.currentUser;
  const idToken = currentUser ? await currentUser.getIdToken().catch(() => '') : '';
  return fetch('/api/finalReviewVideoAccess', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function postAccessAction<T>(body: Record<string, unknown>): Promise<T | null> {
  try {
    const response = await sendAccessAction(body);
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** Admin only. Permission to send one file straight to Bunny, or null when Bunny is not available. */
export const requestBunnyUpload = (videoId: string, title: string) =>
  postAccessAction<{ bunnyId: string; libraryId: string; expires: number; signature: string }>({
    action: 'bunnyUpload',
    videoId,
    title,
  });

const LIBRARY_WAITS_MS = [800, 2500];

/**
 * Reads the video list, or changes it (admin). A busy server or a cut connection is tried again:
 * repeating the same change gives the same list, so nothing is added twice.
 */
export async function requestVideoLibrary(
  action: string,
  body: Record<string, unknown> = {}
): Promise<FinalReviewCatalogSnapshot & { driveFileId?: string }> {
  for (let attempt = 0; ; attempt++) {
    let message = 'تعذر الاتصال بالسيرفر. تأكد من الإنترنت وجرّب تاني.';
    let mayRetry = true;
    try {
      const response = await sendAccessAction({ ...body, action });
      const data = await response.json().catch(() => null);
      if (response.ok && Array.isArray(data?.items)) {
        return { ...data, folders: Array.isArray(data.folders) ? data.folders : [] };
      }
      message = toErrorMessage(data?.error, 'السيرفر مردش دلوقتي، جرّب تاني بعد لحظات.');
      mayRetry = response.status >= 500 || response.ok;
    } catch {
      // no connection: try again below
    }
    if (!mayRetry || attempt >= LIBRARY_WAITS_MS.length) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, LIBRARY_WAITS_MS[attempt]));
  }
}

/** Whether the server's list has the signed-in student as an approved subscriber; null when it did not answer. */
export async function fetchFinalReviewSubscriptionFromServer(): Promise<boolean | null> {
  const data = await postAccessAction<{ isApprovedSubscriber?: boolean }>({ action: 'status' });
  return data ? Boolean(data.isApprovedSubscriber) : null;
}

const SYNC_WAITS_MS = [2_000, 10_000, 30_000];

/**
 * Admin only. Writes these students' approval to the list the videos open from, or with no ids
 * compares the whole list with the approved requests. Tried again when the server does not answer.
 */
export function syncFinalReviewEntitlements(studentIds?: Array<string | undefined>, newStatus?: string): void {
  const ids = (studentIds || []).filter((id): id is string => Boolean(id));
  if (studentIds && ids.length === 0) return;
  const body = {
    action: 'syncEntitlements',
    ...(studentIds ? { studentIds: ids } : {}),
    ...(isApprovedRequestStatus(newStatus) ? { approved: true } : {}),
  };
  void (async () => {
    for (const wait of [0, ...SYNC_WAITS_MS]) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (await postAccessAction(body)) return;
    }
    console.warn('Final Review approval was not saved to the videos list:', ids.length);
  })();
}

/** `direct`: after a break, take the video from the site itself and not from Google or the second server. */
export async function requestFinalReviewVideoPlayback(
  videoId: string,
  signal?: AbortSignal,
  direct = false
): Promise<VideoPlaybackAuthorization> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      authorized: false,
      reason: 'لا يوجد اتصال بالإنترنت. تحقق من الشبكة ثم أعد المحاولة.',
    };
  }

  const worker = direct ? Promise.resolve(false) : isGoogleVideoWorkerReady();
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
      ...(direct ? { direct } : {}),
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

  if (data.googleTicket && (await worker)) {
    return { ...data, streamUrl: `${GOOGLE_VIDEO_PATH}${encodeURIComponent(data.googleTicket)}` };
  }
  return data;
}

export const isFromGoogle = (streamUrl: string | null): boolean => Boolean(streamUrl?.startsWith(GOOGLE_VIDEO_PATH));

export const isFromBunny = (streamUrl: string | null): boolean => /^https:\/\/[^/]+\.b-cdn\.net\//.test(streamUrl ?? '');

/** The second video server's address in a stream link, or null when the site itself sends the video. */
export function secondServerOf(streamUrl: string | null): string | null {
  return streamUrl?.startsWith('http') && !isFromBunny(streamUrl) ? new URL(streamUrl).origin : null;
}

export async function isSecondServerAnswering(origin: string): Promise<boolean> {
  try {
    return (await fetch(`${origin}/api/final-review-video/ready`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
}
