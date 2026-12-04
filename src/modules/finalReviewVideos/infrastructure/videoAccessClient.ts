import { auth } from '../../../config/firebase.ts';
import { toErrorMessage } from '../../../utils/errorMessage.ts';
import { FINAL_REVIEW_SERVICE_ID } from '../domain/constants.ts';
import type { VideoPlaybackAuthorization } from '../domain/types.ts';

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
