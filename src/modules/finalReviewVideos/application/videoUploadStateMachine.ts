import type {
  FinalReviewVideoCatalogItem,
  UploadVideoDraft,
  VideoUploadErrorKind,
  VideoUploadState,
} from '../domain/types.ts';

export const initialUploadDraft: UploadVideoDraft = {
  file: null,
  title: '',
  description: '',
};

export const initialVideoUploadState: VideoUploadState = {
  status: 'idle',
  progress: 0,
  bytesUploaded: 0,
  totalBytes: 0,
  resumableSessionUri: null,
  folderId: null,
  errorMessage: null,
  errorKind: null,
  draft: initialUploadDraft,
  lastUploadedVideo: null,
};

export type VideoUploadAction =
  | { type: 'SET_DRAFT'; patch: Partial<UploadVideoDraft> }
  | { type: 'START_CHECKING_FOLDER'; totalBytes: number }
  | { type: 'FOLDER_RESOLVED'; folderId: string }
  | { type: 'START_UPLOADING' }
  | { type: 'SESSION_URI_CREATED'; sessionUri: string }
  | { type: 'UPLOAD_PROGRESS'; bytesUploaded: number; totalBytes: number; progress: number }
  | { type: 'START_SAVING_DB' }
  | {
      type: 'PAUSE_OFFLINE';
      message: string;
      sessionUri?: string | null;
      bytesUploaded?: number;
    }
  | {
      type: 'FAIL';
      message: string;
      errorKind: VideoUploadErrorKind;
      sessionUri?: string | null;
      bytesUploaded?: number;
    }
  | { type: 'SUCCEED'; video: FinalReviewVideoCatalogItem }
  | { type: 'RESET' };

export function videoUploadReducer(
  state: VideoUploadState,
  action: VideoUploadAction
): VideoUploadState {
  switch (action.type) {
    case 'SET_DRAFT':
      return {
        ...state,
        draft: { ...state.draft, ...action.patch },
        errorMessage: state.status === 'error' ? null : state.errorMessage,
        errorKind: state.status === 'error' ? null : state.errorKind,
      };

    case 'START_CHECKING_FOLDER':
      return {
        ...state,
        status: 'checking_folder',
        totalBytes: action.totalBytes,
        errorMessage: null,
        errorKind: null,
        lastUploadedVideo: null,
      };

    case 'FOLDER_RESOLVED':
      return {
        ...state,
        folderId: action.folderId,
      };

    case 'START_UPLOADING':
      return {
        ...state,
        status: 'uploading',
        errorMessage: null,
        errorKind: null,
      };

    case 'SESSION_URI_CREATED':
      return {
        ...state,
        resumableSessionUri: action.sessionUri,
      };

    case 'UPLOAD_PROGRESS':
      return {
        ...state,
        bytesUploaded: action.bytesUploaded,
        totalBytes: action.totalBytes,
        progress: action.progress,
      };

    case 'START_SAVING_DB':
      return {
        ...state,
        status: 'saving_db',
        progress: 100,
      };

    case 'PAUSE_OFFLINE':
      return {
        ...state,
        status: 'paused_offline',
        errorKind: 'offline',
        errorMessage: action.message,
        resumableSessionUri:
          action.sessionUri !== undefined ? action.sessionUri : state.resumableSessionUri,
        bytesUploaded:
          action.bytesUploaded !== undefined ? action.bytesUploaded : state.bytesUploaded,
      };

    case 'FAIL':
      return {
        ...state,
        status: 'error',
        errorKind: action.errorKind,
        errorMessage: action.message,
        resumableSessionUri:
          action.sessionUri !== undefined ? action.sessionUri : state.resumableSessionUri,
        bytesUploaded:
          action.bytesUploaded !== undefined ? action.bytesUploaded : state.bytesUploaded,
      };

    case 'SUCCEED':
      return {
        ...initialVideoUploadState,
        status: 'success',
        progress: 100,
        lastUploadedVideo: action.video,
      };

    case 'RESET':
      return initialVideoUploadState;

    default:
      return state;
  }
}
