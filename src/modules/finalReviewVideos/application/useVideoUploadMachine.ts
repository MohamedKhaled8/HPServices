import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  FINAL_REVIEW_MAX_VIDEO_SIZE_BYTES,
  FINAL_REVIEW_SERVICE_ID,
  FINAL_REVIEW_SERVICE_KEY,
  FINAL_REVIEW_VIDEOS_FOLDER_NAME,
} from '../domain/constants.ts';
import type {
  FinalReviewVideoCatalogItem,
  FinalReviewVideoSourceRecord,
  NetworkHealthSnapshot,
  UploadVideoDraft,
} from '../domain/types.ts';
import {
  defaultGoogleDriveVideoStorage,
  type DriveUploadVideoResult,
  type IVideoCloudStorageProvider,
} from '../infrastructure/googleDriveVideosStorage.ts';
import {
  defaultFinalReviewVideosRepository,
  type IFinalReviewVideosRepository,
} from '../infrastructure/finalReviewVideosRepository.ts';
import {
  VideoUploadOperationError,
  classifyUploadFailure,
  getNetworkHealthSnapshot,
  subscribeToNetworkHealth,
} from '../infrastructure/networkMonitor.ts';
import {
  initialVideoUploadState,
  videoUploadReducer,
} from './videoUploadStateMachine.ts';

function generateVideoId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `frv_${crypto.randomUUID()}`;
  }
  return `frv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface UseVideoUploadMachineDeps {
  storage?: IVideoCloudStorageProvider;
  repository?: IFinalReviewVideosRepository;
  adminEmail?: string;
}

export function useVideoUploadMachine(deps?: UseVideoUploadMachineDeps) {
  const storage = deps?.storage ?? defaultGoogleDriveVideoStorage;
  const repository = deps?.repository ?? defaultFinalReviewVideosRepository;
  const adminEmail = deps?.adminEmail || 'admin';

  const [state, dispatch] = useReducer(videoUploadReducer, initialVideoUploadState);
  const [networkHealth, setNetworkHealth] = useState<NetworkHealthSnapshot>(
    getNetworkHealthSnapshot
  );

  const abortControllerRef = useRef<AbortController | null>(null);
  // A file that is already on Drive but not in the list yet: trying again only saves it.
  const uploadedRef = useRef<{
    file: File;
    videoId: string;
    createdAt: string;
    result: DriveUploadVideoResult;
  } | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    return subscribeToNetworkHealth((snapshot) => {
      setNetworkHealth(snapshot);
    });
  }, []);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const updateDraft = useCallback((patch: Partial<UploadVideoDraft>) => {
    dispatch({ type: 'SET_DRAFT', patch });
  }, []);

  const cancelUpload = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const resetUpload = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    dispatch({ type: 'RESET' });
  }, []);

  const executeUpload = useCallback(
    async (draftOverride?: UploadVideoDraft) => {
      const current = stateRef.current;
      const draft = draftOverride ?? current.draft;
      const file = draft.file;
      const title = draft.title.trim();

      if (!file) {
        dispatch({
          type: 'FAIL',
          errorKind: 'validation',
          message: 'يرجى اختيار ملف فيديو أولاً.',
        });
        return;
      }

      if (!title) {
        dispatch({
          type: 'FAIL',
          errorKind: 'validation',
          message: 'يرجى إدخال عنوان الفيديو.',
        });
        return;
      }

      if (file.size > FINAL_REVIEW_MAX_VIDEO_SIZE_BYTES) {
        dispatch({
          type: 'FAIL',
          errorKind: 'validation',
          message: 'حجم الفيديو يتجاوز الحد الأقصى المسموح به (2 جيجابايت).',
        });
        return;
      }

      const health = getNetworkHealthSnapshot();
      setNetworkHealth(health);

      if (!health.isOnline) {
        dispatch({
          type: 'PAUSE_OFFLINE',
          message: 'لا يوجد اتصال بالإنترنت حالياً. سيتم تمكين إعادة المحاولة فور عودة الشبكة.',
        });
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        if (uploadedRef.current?.file !== file) {
          dispatch({ type: 'START_CHECKING_FOLDER', totalBytes: file.size });
          const folderId =
            current.folderId || (await storage.ensureVideosFolder(undefined, controller.signal));
          dispatch({ type: 'FOLDER_RESOLVED', folderId });

          dispatch({ type: 'START_UPLOADING' });
          const result = await storage.uploadVideoToSingleFolder({
            file,
            signal: controller.signal,
            isWeakConnection: health.isWeakConnection,
            existingFolderId: folderId,
            existingSessionUri: current.resumableSessionUri,
            onFolderResolved: (resolvedId) => dispatch({ type: 'FOLDER_RESOLVED', folderId: resolvedId }),
            onSessionUriCreated: (sessionUri) =>
              dispatch({ type: 'SESSION_URI_CREATED', sessionUri }),
            onProgress: (bytesUploaded, totalBytes, progress) =>
              dispatch({ type: 'UPLOAD_PROGRESS', bytesUploaded, totalBytes, progress }),
          });
          uploadedRef.current = {
            file,
            videoId: generateVideoId(),
            createdAt: new Date().toISOString(),
            result,
          };
        }

        const { videoId, createdAt: nowIso, result: uploadResult } = uploadedRef.current;
        dispatch({ type: 'START_SAVING_DB' });

        const catalogItem: FinalReviewVideoCatalogItem = {
          id: videoId,
          serviceId: FINAL_REVIEW_SERVICE_ID,
          serviceKey: FINAL_REVIEW_SERVICE_KEY,
          title,
          description: draft.description.trim(),
          fileName: uploadResult.fileName,
          mimeType: uploadResult.mimeType,
          fileSizeBytes: uploadResult.fileSizeBytes,
          ...(typeof draft.durationSeconds === 'number'
            ? { durationSeconds: draft.durationSeconds }
            : {}),
          folderName: FINAL_REVIEW_VIDEOS_FOLDER_NAME,
          ...(draft.groupFolder?.trim() ? { groupFolder: draft.groupFolder.trim() } : {}),
          order: Date.now(),
          isPublished: true,
          ...(draft.isPublic ? { isPublic: true } : {}),
          createdAt: nowIso,
          updatedAt: nowIso,
          createdBy: adminEmail,
        };

        const sourceRecord: FinalReviewVideoSourceRecord = {
          videoId,
          serviceId: FINAL_REVIEW_SERVICE_ID,
          serviceKey: FINAL_REVIEW_SERVICE_KEY,
          driveFileId: uploadResult.driveFileId,
          driveFolderId: uploadResult.driveFolderId,
          folderName: FINAL_REVIEW_VIDEOS_FOLDER_NAME,
          ...(uploadResult.driveWebViewLink
            ? { driveWebViewLink: uploadResult.driveWebViewLink }
            : {}),
          createdAt: nowIso,
          updatedAt: nowIso,
          createdBy: adminEmail,
        };

        await repository.saveVideoRecord(catalogItem, sourceRecord);
        uploadedRef.current = null;
        dispatch({ type: 'SUCCEED', video: catalogItem });
      } catch (err) {
        const kind = classifyUploadFailure(err);
        const opErr = err instanceof VideoUploadOperationError ? err : null;
        const message =
          (err as Error)?.message ||
          'حدث خطأ غير متوقع أثناء رفع الفيديو. يمكنك إعادة المحاولة.';

        if (kind === 'offline') {
          dispatch({
            type: 'PAUSE_OFFLINE',
            message,
            sessionUri: opErr?.resumableSessionUri,
            bytesUploaded: opErr?.bytesUploaded,
          });
          return;
        }

        dispatch({
          type: 'FAIL',
          errorKind: kind,
          message,
          sessionUri: opErr?.resumableSessionUri,
          bytesUploaded: opErr?.bytesUploaded,
        });
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [adminEmail, repository, storage]
  );

  const retryUpload = useCallback(() => {
    return executeUpload();
  }, [executeUpload]);

  return {
    state,
    networkHealth,
    updateDraft,
    startUpload: executeUpload,
    retryUpload,
    cancelUpload,
    resetUpload,
  };
}
