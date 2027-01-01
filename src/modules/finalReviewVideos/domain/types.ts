import type { ServiceRequest } from '../../../types/index.ts';
import type {
  FINAL_REVIEW_SERVICE_ID,
  FINAL_REVIEW_SERVICE_KEY,
  FINAL_REVIEW_VIDEOS_FOLDER_NAME,
} from './constants.ts';

export type FinalReviewServiceId = typeof FINAL_REVIEW_SERVICE_ID;
export type FinalReviewServiceKey = typeof FINAL_REVIEW_SERVICE_KEY;

export type VideoUploadStatus =
  | 'idle'
  | 'checking_folder'
  | 'uploading'
  | 'saving_db'
  | 'paused_offline'
  | 'error'
  | 'success';

export type VideoUploadErrorKind =
  | 'offline'
  | 'network_drop'
  | 'timeout'
  | 'aborted'
  | 'auth'
  | 'validation'
  | 'server'
  | 'unknown';

export interface NetworkHealthSnapshot {
  isOnline: boolean;
  isWeakConnection: boolean;
  effectiveType?: string;
  downlinkMbps?: number;
  rttMs?: number;
  saveData?: boolean;
}

/**
 * Student-safe video catalog item, kept by the server (`api/_videoLibrary.ts`).
 * Intentionally omits raw Google Drive file IDs, tokens, and direct Drive URLs.
 */
export interface FinalReviewVideoCatalogItem {
  id: string;
  serviceId: FinalReviewServiceId;
  serviceKey: FinalReviewServiceKey;
  title: string;
  description: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds?: number;
  /** A picture from the video. Its address ends after a day or two. */
  thumbnailUrl?: string;
  folderName: typeof FINAL_REVIEW_VIDEOS_FOLDER_NAME;
  groupFolder?: string;
  order: number;
  isPublished: boolean;
  isPublic?: boolean;
  /** Uploaded, but cannot play yet, or its file could not be converted. Only the dashboard is told. */
  preparing?: 'running' | 'failed';
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

/**
 * Admin/server-only place of the file: on Bunny, or on Google Drive when Bunny did not take it, kept beside the list and never sent to students.
 */
export interface FinalReviewVideoSourceRecord {
  videoId: string;
  serviceId: FinalReviewServiceId;
  serviceKey: FinalReviewServiceKey;
  bunnyId?: string;
  driveFileId?: string;
  driveFolderId?: string;
  folderName: typeof FINAL_REVIEW_VIDEOS_FOLDER_NAME;
  driveWebViewLink?: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export type FinalReviewAccessReason =
  | 'unlocked_admin'
  | 'unlocked_approved'
  | 'awaiting_approval'
  | 'not_subscribed'
  | 'unauthenticated'
  | 'wrong_service';

export interface FinalReviewAccessEvaluation {
  isAuthenticated: boolean;
  isAdmin: boolean;
  hasSubscription: boolean;
  isApproved: boolean;
  isUnlocked: boolean;
  reason: FinalReviewAccessReason;
  matchedRequestStatus?: ServiceRequest['status'] | string;
}

export interface VideoQuality {
  height: number;
  url: string;
}

export interface VideoPlaybackAuthorization {
  authorized: boolean;
  streamUrl?: string;
  /** The same video in each quality, smallest first. Missing when only one file exists. */
  qualities?: VideoQuality[];
  /** Given when the browser may take the video straight from Google. */
  googleTicket?: string;
  expiresAt?: number;
  watermarkText?: string;
  reason?: string;
}

export interface UploadVideoDraft {
  file: File | null;
  title: string;
  description: string;
  durationSeconds?: number;
  groupFolder?: string;
  isPublic?: boolean;
}

export interface VideoUploadState {
  status: VideoUploadStatus;
  progress: number;
  bytesUploaded: number;
  totalBytes: number;
  resumableSessionUri: string | null;
  folderId: string | null;
  errorMessage: string | null;
  errorKind: VideoUploadErrorKind | null;
  draft: UploadVideoDraft;
  lastUploadedVideo: FinalReviewVideoCatalogItem | null;
}
