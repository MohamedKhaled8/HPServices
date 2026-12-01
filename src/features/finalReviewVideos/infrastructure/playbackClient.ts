import { auth } from '../../../config/firebase.ts';

export interface PlaybackTicket {
  streamPath: string;
}

/**
 * Asks the permission-checked endpoint for a same-origin stream path.
 * The response is rejected unless the caller is an approved Final Review subscriber.
 * Drive links are never part of this contract.
 */
export async function requestPlaybackTicket(videoId: string, signal?: AbortSignal): Promise<PlaybackTicket> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error('يلزم تسجيل الدخول لتشغيل الفيديو');

  const response = await fetch('/api/finalReviewVideoPlayback', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ videoId }),
    signal,
  });

  if (response.status === 403) {
    throw new Error('LOCKED');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || 'تعذر التحقق من صلاحية المشاهدة');
  }
  const data = await response.json();
  if (typeof data.streamPath !== 'string' || data.streamPath.includes('drive.google.com')) {
    throw new Error('مسار التشغيل غير صالح');
  }
  return { streamPath: data.streamPath };
}
