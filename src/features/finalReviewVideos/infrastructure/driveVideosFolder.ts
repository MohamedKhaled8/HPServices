import { getGoogleDriveAccessToken } from '../../../services/googleDriveService.ts';
import { VIDEOS_FOLDER_NAME } from '../domain/constants.ts';
import type { DriveFolderLookup } from '../domain/types.ts';
import { pickExistingVideosFolder } from './folderSelection.ts';

let sessionFolderId: string | null = null;
let folderRequest: Promise<string> | null = null;

async function driveFetch(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  const accessToken = await getGoogleDriveAccessToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  return fetch(`https://www.googleapis.com${path}`, { ...init, headers, signal });
}

async function findVideosFolders(signal?: AbortSignal): Promise<DriveFolderLookup[]> {
  const q = `name = '${VIDEOS_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const url =
    `/drive/v3/files?q=${encodeURIComponent(q)}` +
    '&fields=files(id,name)&pageSize=10&spaces=drive&supportsAllDrives=true&includeItemsFromAllDrives=true';
  const response = await driveFetch(url, { method: 'GET' }, signal);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.error?.message || 'تعذر البحث عن مجلد الفيديوهات');
  }
  const data = await response.json();
  return Array.isArray(data.files) ? data.files : [];
}

async function createVideosFolder(signal?: AbortSignal): Promise<DriveFolderLookup> {
  const response = await driveFetch(
    '/drive/v3/files?fields=id,name&supportsAllDrives=true',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: VIDEOS_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    },
    signal
  );
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.error?.message || 'تعذر إنشاء مجلد الفيديوهات');
  }
  return response.json();
}

/**
 * One shared فيديوز container. Search first, create only when missing,
 * and keep the id for the rest of the session so later uploads reuse it.
 */
async function resolveVideosFolder(signal?: AbortSignal): Promise<string> {
  if (sessionFolderId) return sessionFolderId;

  const existing = pickExistingVideosFolder(await findVideosFolders(signal));
  if (existing) {
    sessionFolderId = existing.id;
    return existing.id;
  }

  const created = await createVideosFolder(signal);
  const confirmed = pickExistingVideosFolder(await findVideosFolders(signal)) ?? created;
  sessionFolderId = confirmed.id;
  return confirmed.id;
}

export function ensureVideosFolder(signal?: AbortSignal): Promise<string> {
  if (sessionFolderId) return Promise.resolve(sessionFolderId);
  if (!folderRequest) {
    folderRequest = resolveVideosFolder(signal).finally(() => {
      folderRequest = null;
    });
  }
  return folderRequest;
}

export function resetVideosFolderCache(): void {
  sessionFolderId = null;
  folderRequest = null;
}
