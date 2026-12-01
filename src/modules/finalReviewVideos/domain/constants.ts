export const FINAL_REVIEW_SERVICE_ID = '8' as const;
export const FINAL_REVIEW_SERVICE_KEY = 'final_review' as const;
export const FINAL_REVIEW_SERVICE_NAME_AR = 'المراجعة النهائية' as const;

/**
 * Single shared Google Drive folder name for all Final Review videos.
 * All uploads must reuse this single container instead of creating per-video folders.
 */
export const FINAL_REVIEW_VIDEOS_FOLDER_NAME = 'فيديوز' as const;

/**
 * Firestore locations:
 * - Public/student-safe catalog lives in `config/finalReviewVideos` (contains NO Drive file IDs or raw URLs).
 * - Protected Drive references live in `finalReviewVideoSources/{videoId}` (admin/server-only).
 */
export const FINAL_REVIEW_VIDEOS_CONFIG_COLLECTION = 'config' as const;
export const FINAL_REVIEW_VIDEOS_CONFIG_DOC = 'finalReviewVideos' as const;
export const FINAL_REVIEW_VIDEO_SOURCES_COLLECTION = 'finalReviewVideoSources' as const;

export const FINAL_REVIEW_LOCKED_MESSAGE =
  'للمشتركين فقط — اشترك في خدمة المراجعة النهائية وانتظر الموافقة لفتح الفيديو' as const;

export const FINAL_REVIEW_AWAITING_APPROVAL_MESSAGE =
  'طلبك قيد المراجعة — سيتم فتح الفيديو تلقائياً فور موافقة الإدارة على اشتراكك في المراجعة النهائية' as const;

export const FINAL_REVIEW_MAX_VIDEO_SIZE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

export const FINAL_REVIEW_ACCEPTED_VIDEO_MIMES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  'video/ogg',
] as const;

export const FINAL_REVIEW_ACCEPTED_VIDEO_EXTENSIONS = [
  '.mp4',
  '.webm',
  '.mov',
  '.mkv',
  '.ogv',
  '.m4v',
] as const;
