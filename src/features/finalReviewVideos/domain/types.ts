export type UploadPhase =
  | 'idle'
  | 'checking_folder'
  | 'uploading'
  | 'saving_db'
  | 'paused_offline'
  | 'error'
  | 'success';

export type ConnectionQuality = 'offline' | 'weak' | 'online';

export type FinalReviewAccess = 'none' | 'pending' | 'approved';

/** Safe card. Must never carry a Drive file id or a playable URL. */
export interface FinalReviewVideoCard {
  id: string;
  serviceId: 'final_review';
  catalogServiceId: '8';
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string | null;
}

export interface FinalReviewVideoSecret {
  videoId: string;
  serviceId: 'final_review';
  driveFileId: string;
  folderId: string;
}

export interface DriveFolderLookup {
  id: string;
  name: string;
}

export interface UploadedDriveVideo {
  driveFileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface NetworkSnapshot {
  onLine: boolean;
  effectiveType?: string;
  downlinkMbps?: number;
  saveData?: boolean;
}
