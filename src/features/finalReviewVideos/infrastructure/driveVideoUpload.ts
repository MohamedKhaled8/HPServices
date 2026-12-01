import { getGoogleDriveAccessToken, invalidateDriveToken } from '../../../services/googleDriveService.ts';
import type { UploadedDriveVideo } from '../domain/types.ts';

export interface UploadProgress {
  loaded: number;
  total: number;
}

/**
 * Upload into an existing folder. The file stays private: no "anyone" permission
 * is granted, and no Google Drive web link is returned to the UI.
 * AbortController is bridged to XHR so cancellation and offline drops stop the socket.
 */
export function uploadVideoToFolder(
  file: File,
  folderId: string,
  signal: AbortSignal,
  onProgress?: (progress: UploadProgress) => void
): Promise<UploadedDriveVideo> {
  return new Promise(async (resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    let accessToken: string;
    try {
      accessToken = await getGoogleDriveAccessToken();
    } catch (error) {
      reject(error);
      return;
    }

    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const metadata = {
      name: file.name,
      mimeType: file.type || 'video/mp4',
      parents: [folderId],
    };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', file);

    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal.addEventListener('abort', onAbort);

    xhr.open(
      'POST',
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size'
    );
    xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.({ loaded: event.loaded, total: event.total });
    };
    xhr.onerror = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new Error('انقطع الاتصال أثناء رفع الفيديو'));
    };
    xhr.onabort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort);
      if (xhr.status === 401) invalidateDriveToken();
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(`فشل رفع الفيديو (${xhr.status})`));
        return;
      }
      try {
        const data = JSON.parse(xhr.responseText);
        resolve({
          driveFileId: data.id,
          fileName: data.name || file.name,
          mimeType: data.mimeType || file.type || 'video/mp4',
          sizeBytes: Number(data.size || file.size || 0),
        });
      } catch {
        reject(new Error('استجابة غير صالحة من Google Drive'));
      }
    };
    xhr.send(form);
  });
}
