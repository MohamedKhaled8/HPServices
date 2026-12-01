import {
  FINAL_REVIEW_VIDEOS_FOLDER_NAME,
} from '../domain/constants.ts';
import {
  VideoUploadOperationError,
  classifyUploadFailure,
} from './networkMonitor.ts';
import {
  getGoogleDriveAccessToken,
  invalidateDriveToken,
  deleteFromGoogleDrive,
} from '../../../services/googleDriveService.ts';

export interface DriveUploadVideoInput {
  file: File;
  accessToken?: string;
  signal?: AbortSignal;
  isWeakConnection?: boolean;
  existingSessionUri?: string | null;
  existingFolderId?: string | null;
  onProgress?: (bytesUploaded: number, totalBytes: number, percent: number) => void;
  onFolderResolved?: (folderId: string) => void;
  onSessionUriCreated?: (sessionUri: string) => void;
}

export interface DriveUploadVideoResult {
  driveFileId: string;
  driveFolderId: string;
  folderName: typeof FINAL_REVIEW_VIDEOS_FOLDER_NAME;
  driveWebViewLink?: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
}

export interface IVideoCloudStorageProvider {
  ensureVideosFolder(accessToken?: string, signal?: AbortSignal): Promise<string>;
  uploadVideoToSingleFolder(input: DriveUploadVideoInput): Promise<DriveUploadVideoResult>;
  deleteVideo(driveFileId: string): Promise<boolean>;
}

const DRIVE_FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_ENDPOINT = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

// Adaptive chunk sizes: smaller chunks on weak connections recover better on Retry
const NORMAL_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB (multiple of 256 KiB as required by Google Drive)
const WEAK_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB (multiple of 256 KiB)

export interface DriveFetchLike {
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

function escapeDriveQueryString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function getOptionalParentFolderId(): string | null {
  try {
    const raw = (import.meta as { env?: Record<string, string | undefined> })?.env
      ?.VITE_GOOGLE_DRIVE_VIDEOS_PARENT_ID;
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function assertOnline(sessionUri: string | null = null, bytesUploaded = 0): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new VideoUploadOperationError(
      'لا يوجد اتصال بالإنترنت حالياً. تم إيقاف الرفع مؤقتاً ويمكنك المتابعة عند عودة الاتصال.',
      'offline',
      { resumableSessionUri: sessionUri, bytesUploaded }
    );
  }
}

export class GoogleDriveVideoStorageProvider implements IVideoCloudStorageProvider {
  private readonly fetchImpl: DriveFetchLike;
  private readonly getTokenImpl: (timeoutMs?: number) => Promise<string>;
  private readonly invalidateTokenImpl: () => void;
  private readonly deleteFileImpl: (fileIdOrUrl: string) => Promise<boolean>;

  private cachedVideosFolderId: string | null = null;
  private inFlightFolderPromise: Promise<string> | null = null;

  constructor(deps?: {
    fetchImpl?: DriveFetchLike;
    getTokenImpl?: (timeoutMs?: number) => Promise<string>;
    invalidateTokenImpl?: () => void;
    deleteFileImpl?: (fileIdOrUrl: string) => Promise<boolean>;
  }) {
    this.fetchImpl = deps?.fetchImpl ?? ((url, init) => fetch(url, init));
    this.getTokenImpl = deps?.getTokenImpl ?? getGoogleDriveAccessToken;
    this.invalidateTokenImpl = deps?.invalidateTokenImpl ?? invalidateDriveToken;
    this.deleteFileImpl = deps?.deleteFileImpl ?? deleteFromGoogleDrive;
  }

  public clearFolderCache(): void {
    this.cachedVideosFolderId = null;
  }

  /**
   * Ensures a SINGLE shared Google Drive folder named `فيديوز` exists.
   * - Reuses existing folder if already present (never creates duplicates or per-video folders).
   * - Creates it once if missing.
   * - Deduplicates concurrent checks with `inFlightFolderPromise`.
   */
  public async ensureVideosFolder(
    providedToken?: string,
    signal?: AbortSignal
  ): Promise<string> {
    assertOnline();

    if (this.cachedVideosFolderId) {
      const stillExists = await this.verifyFolderExists(
        this.cachedVideosFolderId,
        providedToken,
        signal
      );
      if (stillExists) return this.cachedVideosFolderId;
      this.cachedVideosFolderId = null;
    }

    if (this.inFlightFolderPromise) {
      return this.inFlightFolderPromise;
    }

    this.inFlightFolderPromise = (async () => {
      try {
        const token = providedToken || (await this.getTokenImpl());
        const parentId = getOptionalParentFolderId();

        const queryParts = [
          `name = '${escapeDriveQueryString(FINAL_REVIEW_VIDEOS_FOLDER_NAME)}'`,
          `mimeType = '${FOLDER_MIME_TYPE}'`,
          'trashed = false',
        ];
        if (parentId) {
          queryParts.push(`'${escapeDriveQueryString(parentId)}' in parents`);
        }

        const searchParams = new URLSearchParams({
          q: queryParts.join(' and '),
          fields: 'files(id,name,trashed)',
          pageSize: '5',
          spaces: 'drive',
        });

        const listRes = await this.fetchImpl(`${DRIVE_FILES_ENDPOINT}?${searchParams.toString()}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal,
        });

        if (listRes.status === 401) {
          this.invalidateTokenImpl();
          throw new VideoUploadOperationError(
            'انتهت صلاحية جلسة Google Drive. أعد المحاولة لتحديث التصريح.',
            'auth'
          );
        }

        if (!listRes.ok) {
          const text = await listRes.text().catch(() => '');
          throw new VideoUploadOperationError(
            `تعذر البحث عن مجلد "${FINAL_REVIEW_VIDEOS_FOLDER_NAME}" (${listRes.status}): ${text.slice(0, 140)}`,
            'server'
          );
        }

        const listJson = (await listRes.json()) as { files?: Array<{ id: string; name: string }> };
        const existing = listJson.files?.find(
          (f) => f?.id && f?.name === FINAL_REVIEW_VIDEOS_FOLDER_NAME
        );

        if (existing?.id) {
          this.cachedVideosFolderId = existing.id;
          return existing.id;
        }

        // Create the single `فيديوز` folder once
        const createBody: Record<string, unknown> = {
          name: FINAL_REVIEW_VIDEOS_FOLDER_NAME,
          mimeType: FOLDER_MIME_TYPE,
        };
        if (parentId) {
          createBody.parents = [parentId];
        }

        const createRes = await this.fetchImpl(`${DRIVE_FILES_ENDPOINT}?fields=id,name`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(createBody),
          signal,
        });

        if (createRes.status === 401) {
          this.invalidateTokenImpl();
          throw new VideoUploadOperationError(
            'انتهت صلاحية جلسة Google Drive أثناء إنشاء المجلد.',
            'auth'
          );
        }

        if (!createRes.ok) {
          const text = await createRes.text().catch(() => '');
          throw new VideoUploadOperationError(
            `فشل إنشاء مجلد "${FINAL_REVIEW_VIDEOS_FOLDER_NAME}" (${createRes.status}): ${text.slice(0, 140)}`,
            'server'
          );
        }

        const created = (await createRes.json()) as { id: string };
        if (!created?.id) {
          throw new VideoUploadOperationError(
            'لم يُرجع Google Drive معرف المجلد بعد الإنشاء.',
            'server'
          );
        }

        this.cachedVideosFolderId = created.id;
        return created.id;
      } catch (err) {
        if (err instanceof VideoUploadOperationError) throw err;
        const kind = classifyUploadFailure(err);
        if (kind === 'aborted') {
          throw new VideoUploadOperationError('تم إلغاء عملية التحقق من المجلد.', 'aborted', { cause: err });
        }
        if (kind === 'offline') {
          throw new VideoUploadOperationError(
            'انقطع الاتصال بالإنترنت أثناء التحقق من مجلد الفيديوهات.',
            'offline',
            { cause: err }
          );
        }
        throw new VideoUploadOperationError(
          (err as Error)?.message || 'تعذر الوصول إلى مجلد الفيديوهات على Google Drive.',
          kind === 'unknown' ? 'network_drop' : kind,
          { cause: err }
        );
      } finally {
        this.inFlightFolderPromise = null;
      }
    })();

    return this.inFlightFolderPromise;
  }

  private async verifyFolderExists(
    folderId: string,
    providedToken?: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    try {
      const token = providedToken || (await this.getTokenImpl());
      const res = await this.fetchImpl(
        `${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(folderId)}?fields=id,trashed`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
          signal,
        }
      );
      if (!res.ok) return false;
      const data = (await res.json()) as { id?: string; trashed?: boolean };
      return Boolean(data?.id) && !data?.trashed;
    } catch {
      return false;
    }
  }

  /**
   * Uploads video into the single `فيديوز` folder using Google Drive Resumable Upload API.
   * Supports:
   * - Chunked progress reporting without blocking UI
   * - Clean cancellation via AbortController
   * - Mid-upload resume offset query on Retry (`Content-Range: bytes *\/total`)
   */
  public async uploadVideoToSingleFolder(
    input: DriveUploadVideoInput
  ): Promise<DriveUploadVideoResult> {
    const {
      file,
      signal,
      isWeakConnection = false,
      onProgress,
      onFolderResolved,
      onSessionUriCreated,
    } = input;

    assertOnline(input.existingSessionUri ?? null, 0);

    const token = input.accessToken || (await this.getTokenImpl());
    const folderId =
      input.existingFolderId || (await this.ensureVideosFolder(token, signal));
    onFolderResolved?.(folderId);

    const mimeType = file.type || 'video/mp4';
    const totalBytes = file.size;
    let sessionUri = input.existingSessionUri || null;
    let offset = 0;

    if (sessionUri) {
      const queriedOffset = await this.queryResumableOffset(sessionUri, totalBytes, signal);
      if (queriedOffset === null) {
        // Session expired or invalid; start a fresh resumable session inside the same folder
        sessionUri = null;
      } else {
        offset = queriedOffset;
        onProgress?.(offset, totalBytes, totalBytes > 0 ? Math.round((offset / totalBytes) * 100) : 0);
      }
    }

    if (!sessionUri) {
      sessionUri = await this.initiateResumableSession(
        {
          token,
          folderId,
          fileName: file.name,
          mimeType,
          totalBytes,
        },
        signal
      );
      onSessionUriCreated?.(sessionUri);
    }

    const chunkSize = isWeakConnection ? WEAK_CHUNK_BYTES : NORMAL_CHUNK_BYTES;

    // Upload chunk-by-chunk so mid-upload drops keep exact progress and Retry resumes cleanly
    while (offset < totalBytes || totalBytes === 0) {
      assertOnline(sessionUri, offset);
      if (signal?.aborted) {
        throw new VideoUploadOperationError('تم إلغاء رفع الفيديو.', 'aborted', {
          resumableSessionUri: sessionUri,
          bytesUploaded: offset,
        });
      }

      const end = totalBytes === 0 ? 0 : Math.min(offset + chunkSize, totalBytes);
      const chunk = file.slice(offset, end);
      const contentRange =
        totalBytes === 0
          ? 'bytes */0'
          : `bytes ${offset}-${end - 1}/${totalBytes}`;

      let chunkRes: Response;
      try {
        chunkRes = await this.uploadChunkWithTimeout(
          sessionUri,
          chunk,
          mimeType,
          contentRange,
          isWeakConnection ? 120_000 : 60_000,
          signal
        );
      } catch (err) {
        if (err instanceof VideoUploadOperationError) throw err;
        const kind = classifyUploadFailure(err);
        throw new VideoUploadOperationError(
          kind === 'offline'
            ? 'انقطع الاتصال بالإنترنت أثناء الرفع. يمكنك استئناف الرفع عند عودة الشبكة.'
            : kind === 'aborted'
              ? 'تم إلغاء رفع الفيديو.'
              : 'انقطع الاتصال أثناء رفع الفيديو. اضغط «إعادة المحاولة» لاستكمال الرفع.',
          kind === 'unknown' ? 'network_drop' : kind,
          {
            resumableSessionUri: sessionUri,
            bytesUploaded: offset,
            cause: err,
          }
        );
      }

      // 308 Resume Incomplete -> advance offset
      if (chunkRes.status === 308) {
        const rangeHeader = chunkRes.headers.get('Range');
        const nextOffset = parseDriveRangeUpperBound(rangeHeader);
        offset = nextOffset !== null ? nextOffset + 1 : end;
        const pct = totalBytes > 0 ? Math.min(99, Math.round((offset / totalBytes) * 100)) : 99;
        onProgress?.(offset, totalBytes, pct);
        continue;
      }

      // 200 / 201 -> final chunk succeeded
      if (chunkRes.ok) {
        const uploaded = (await chunkRes.json()) as {
          id: string;
          name?: string;
          mimeType?: string;
          webViewLink?: string;
        };
        onProgress?.(totalBytes, totalBytes, 100);
        return {
          driveFileId: uploaded.id,
          driveFolderId: folderId,
          folderName: FINAL_REVIEW_VIDEOS_FOLDER_NAME,
          driveWebViewLink: uploaded.webViewLink,
          fileName: uploaded.name || file.name,
          mimeType: uploaded.mimeType || mimeType,
          fileSizeBytes: totalBytes,
        };
      }

      if (chunkRes.status === 401) {
        this.invalidateTokenImpl();
        throw new VideoUploadOperationError(
          'انتهت صلاحية رمز الوصول أثناء الرفع. يرجى إعادة المحاولة.',
          'auth',
          { resumableSessionUri: sessionUri, bytesUploaded: offset }
        );
      }

      const errText = await chunkRes.text().catch(() => '');
      throw new VideoUploadOperationError(
        `فشل رفع جزء الفيديو (${chunkRes.status}): ${errText.slice(0, 140)}`,
        chunkRes.status >= 500 ? 'server' : 'network_drop',
        { resumableSessionUri: sessionUri, bytesUploaded: offset }
      );
    }

    throw new VideoUploadOperationError(
      'انتهت عملية الرفع دون استلام تأكيد من Google Drive.',
      'server',
      { resumableSessionUri: sessionUri, bytesUploaded: offset }
    );
  }

  private async initiateResumableSession(
    params: {
      token: string;
      folderId: string;
      fileName: string;
      mimeType: string;
      totalBytes: number;
    },
    signal?: AbortSignal
  ): Promise<string> {
    const res = await this.fetchImpl(
      `${DRIVE_UPLOAD_ENDPOINT}?uploadType=resumable&fields=id,name,mimeType,webViewLink`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': params.mimeType,
          'X-Upload-Content-Length': String(params.totalBytes),
        },
        body: JSON.stringify({
          name: params.fileName,
          mimeType: params.mimeType,
          parents: [params.folderId],
        }),
        signal,
      }
    );

    if (res.status === 401) {
      this.invalidateTokenImpl();
      throw new VideoUploadOperationError('انتهت صلاحية جلسة Google Drive.', 'auth');
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new VideoUploadOperationError(
        `تعذر بدء جلسة رفع الفيديو (${res.status}): ${errText.slice(0, 140)}`,
        'server'
      );
    }

    const location = res.headers.get('Location') || res.headers.get('location');
    if (!location) {
      throw new VideoUploadOperationError(
        'لم يتم استلام رابط الجلسة الاستئنافية من Google Drive.',
        'server'
      );
    }
    return location;
  }

  private async queryResumableOffset(
    sessionUri: string,
    totalBytes: number,
    signal?: AbortSignal
  ): Promise<number | null> {
    try {
      const res = await this.fetchImpl(sessionUri, {
        method: 'PUT',
        headers: {
          'Content-Range': `bytes */${totalBytes}`,
        },
        signal,
      });
      if (res.status === 308) {
        const upper = parseDriveRangeUpperBound(res.headers.get('Range'));
        return upper !== null ? upper + 1 : 0;
      }
      if (res.status === 404 || res.status === 410) {
        return null;
      }
      return 0;
    } catch {
      return null;
    }
  }

  private async uploadChunkWithTimeout(
    sessionUri: string,
    chunk: Blob,
    mimeType: string,
    contentRange: string,
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<Response> {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    const onOffline = () => controller.abort();

    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', onOffline, { once: true });
    }

    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await this.fetchImpl(sessionUri, {
        method: 'PUT',
        headers: {
          'Content-Type': mimeType,
          'Content-Range': contentRange,
        },
        body: chunk,
        signal: controller.signal,
      });
    } catch (err) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new VideoUploadOperationError(
          'انقطع الاتصال بالإنترنت أثناء رفع الفيديو.',
          'offline',
          { resumableSessionUri: sessionUri, cause: err }
        );
      }
      if (externalSignal?.aborted) {
        throw new VideoUploadOperationError('تم إلغاء الرفع بواسطة المستخدم.', 'aborted', {
          resumableSessionUri: sessionUri,
          cause: err,
        });
      }
      if (controller.signal.aborted) {
        throw new VideoUploadOperationError(
          'انتهت مهلة إرسال جزء من الفيديو بسبب بطء الشبكة. يمكنك إعادة المحاولة لاستكمال الرفع.',
          'timeout',
          { resumableSessionUri: sessionUri, cause: err }
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      if (typeof window !== 'undefined') {
        window.removeEventListener('offline', onOffline);
      }
    }
  }

  public async deleteVideo(driveFileId: string): Promise<boolean> {
    return this.deleteFileImpl(driveFileId);
  }
}

export function parseDriveRangeUpperBound(rangeHeader: string | null): number | null {
  if (!rangeHeader) return null;
  const match = rangeHeader.match(/bytes=\d+-(\d+)/i);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

export const defaultGoogleDriveVideoStorage = new GoogleDriveVideoStorageProvider();
