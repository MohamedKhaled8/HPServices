import {
  FINAL_REVIEW_SERVICE_ID,
  FINAL_REVIEW_SERVICE_KEY,
  FINAL_REVIEW_VIDEOS_FOLDER_NAME,
} from './constants.ts';
import type { FinalReviewVideoCatalogItem } from './types.ts';

/**
 * Static public Final Review videos that work even when Firestore quota is exhausted.
 * Keep matching driveFileId entries in `api/finalReviewVideoAccess.ts` (`STATIC_PUBLIC_DRIVE_SOURCES`).
 */
export const STATIC_PUBLIC_DRIVE_IDS: Record<string, string> = {
  static_edtech_ch1_review: '1p2xw5Q6utWNO2MP0rmFmGmJPWTnM3kQt',
};

export function getStaticPublicDriveId(videoId: string): string | null {
  return STATIC_PUBLIC_DRIVE_IDS[videoId] || null;
}

export const STATIC_PUBLIC_FINAL_REVIEW_VIDEOS: FinalReviewVideoCatalogItem[] = [
  createStaticPublicVideoItem({
    id: 'static_edtech_ch1_review',
    title: 'مراجعة الفصل الأول تكنولوجيا التعليم',
    fileSizeBytes: 105067315, // ~100.2 MB
    groupFolder: 'تكنولوجيا',
  }),
];

export function createStaticPublicVideoItem(input: {
  id: string;
  title: string;
  description?: string;
  fileName?: string;
  fileSizeBytes?: number;
  groupFolder?: string;
  order?: number;
}): FinalReviewVideoCatalogItem {
  const nowIso = '2026-12-04T00:00:00.000Z';
  return {
    id: input.id,
    serviceId: FINAL_REVIEW_SERVICE_ID,
    serviceKey: FINAL_REVIEW_SERVICE_KEY,
    title: input.title,
    description: input.description || '',
    fileName: input.fileName || `${input.id}.mp4`,
    mimeType: 'video/mp4',
    fileSizeBytes: input.fileSizeBytes || 0,
    folderName: FINAL_REVIEW_VIDEOS_FOLDER_NAME,
    ...(input.groupFolder ? { groupFolder: input.groupFolder } : {}),
    order: input.order ?? -100,
    isPublished: true,
    isPublic: true,
    createdAt: nowIso,
    updatedAt: nowIso,
    createdBy: 'static',
  };
}
