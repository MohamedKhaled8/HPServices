import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from '../../../config/firebase.ts';
import {
  FINAL_REVIEW_CATALOG_SERVICE_ID,
  FINAL_REVIEW_SERVICE_KEY,
  FINAL_REVIEW_VIDEOS_COLLECTION,
  FINAL_REVIEW_VIDEO_SECRETS_COLLECTION,
} from '../domain/constants.ts';
import type { FinalReviewVideoCard, UploadedDriveVideo } from '../domain/types.ts';

function toCard(id: string, data: Record<string, unknown>): FinalReviewVideoCard | null {
  if (data.serviceId !== FINAL_REVIEW_SERVICE_KEY) return null;
  const created = data.createdAt as { toDate?: () => Date } | string | undefined;
  let createdAt: string | null = null;
  if (created && typeof created === 'object' && typeof created.toDate === 'function') {
    createdAt = created.toDate().toISOString();
  } else if (typeof created === 'string') {
    createdAt = created;
  }
  return {
    id,
    serviceId: FINAL_REVIEW_SERVICE_KEY,
    catalogServiceId: FINAL_REVIEW_CATALOG_SERVICE_ID,
    title: String(data.title || data.fileName || 'فيديو'),
    fileName: String(data.fileName || ''),
    mimeType: String(data.mimeType || 'video/mp4'),
    sizeBytes: Number(data.sizeBytes || 0),
    createdAt,
  };
}

export function subscribeFinalReviewVideos(
  onChange: (videos: FinalReviewVideoCard[]) => void,
  onError: (error: Error) => void
): () => void {
  const videosQuery = query(
    collection(db, FINAL_REVIEW_VIDEOS_COLLECTION),
    where('serviceId', '==', FINAL_REVIEW_SERVICE_KEY)
  );
  return onSnapshot(
    videosQuery,
    (snapshot) => {
      const cards = snapshot.docs
        .map((item) => toCard(item.id, item.data() as Record<string, unknown>))
        .filter((item): item is FinalReviewVideoCard => item !== null)
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      onChange(cards);
    },
    (error) => onError(error instanceof Error ? error : new Error('تعذر تحميل الفيديوهات'))
  );
}

/**
 * Public row has display metadata only. The Drive file id is written to a
 * separate admin-only document and is never placed on the card returned to React.
 */
export async function saveFinalReviewVideo(input: {
  title: string;
  folderId: string;
  uploaded: UploadedDriveVideo;
}): Promise<string> {
  const videoRef = doc(collection(db, FINAL_REVIEW_VIDEOS_COLLECTION));
  const secretRef = doc(db, FINAL_REVIEW_VIDEO_SECRETS_COLLECTION, videoRef.id);
  try {
    await setDoc(videoRef, {
      serviceId: FINAL_REVIEW_SERVICE_KEY,
      catalogServiceId: FINAL_REVIEW_CATALOG_SERVICE_ID,
      title: input.title.trim(),
      fileName: input.uploaded.fileName,
      mimeType: input.uploaded.mimeType,
      sizeBytes: input.uploaded.sizeBytes,
      createdAt: serverTimestamp(),
      uploadedBy: auth.currentUser?.uid || null,
    });
    await setDoc(secretRef, {
      videoId: videoRef.id,
      serviceId: FINAL_REVIEW_SERVICE_KEY,
      driveFileId: input.uploaded.driveFileId,
      folderId: input.folderId,
    });
  } catch (error) {
    await deleteDoc(videoRef).catch(() => undefined);
    await deleteDoc(secretRef).catch(() => undefined);
    throw error;
  }
  return videoRef.id;
}
