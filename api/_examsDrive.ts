const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface ExamsDriveStructure {
  rootFolderId: string;
}

let cachedRootFolderId: string | null = null;
let inFlightEnsure: Promise<ExamsDriveStructure> | null = null;

function escapeQuery(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function invalidateDriveStructureCache(): void {
  cachedRootFolderId = null;
}

export async function getDriveAccessToken(): Promise<string> {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID || process.env.VITE_GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret =
    process.env.GOOGLE_DRIVE_CLIENT_SECRET || process.env.VITE_GOOGLE_DRIVE_CLIENT_SECRET;
  const refreshToken =
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN || process.env.VITE_GOOGLE_DRIVE_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('CONFIG_ERROR: Google Drive credentials not configured on server');
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!res.ok) {
    throw new Error(`Drive token refresh failed (${res.status})`);
  }
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

async function findFolder(
  token: string,
  name: string,
  parentId?: string | null
): Promise<string | null> {
  const parts = [`name = '${escapeQuery(name)}'`, `mimeType = '${FOLDER_MIME}'`, 'trashed = false'];
  if (parentId) parts.push(`'${escapeQuery(parentId)}' in parents`);
  const params = new URLSearchParams({
    q: parts.join(' and '),
    fields: 'files(id,name)',
    pageSize: '5',
    spaces: 'drive',
  });
  const res = await fetch(`${DRIVE_FILES_URL}?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Drive search failed (${res.status})`);
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id || null;
}

export async function listSubfolders(
  token: string,
  parentId: string
): Promise<Array<{ id: string; name: string }>> {
  const params = new URLSearchParams({
    q: `'${escapeQuery(parentId)}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`,
    fields: 'files(id,name)',
    pageSize: '500',
    spaces: 'drive',
  });
  const res = await fetch(`${DRIVE_FILES_URL}?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Drive list subfolders failed (${res.status})`);
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files || [];
}

export async function createFolder(
  token: string,
  name: string,
  parentId?: string | null
): Promise<string> {
  const body: Record<string, unknown> = { name, mimeType: FOLDER_MIME };
  if (parentId) body.parents = [parentId];
  const res = await fetch(`${DRIVE_FILES_URL}?fields=id`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Failed to create Drive folder ${name} (${res.status})`);
  const data = (await res.json()) as { id: string };
  return data.id;
}

export async function ensureFolder(
  token: string,
  name: string,
  parentId?: string | null
): Promise<string> {
  const existing = await findFolder(token, name, parentId);
  if (existing) return existing;
  return createFolder(token, name, parentId);
}

export async function deleteDriveFile(token: string, fileId: string): Promise<void> {
  if (!fileId) return;
  const res = await fetch(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Failed to delete Drive file ${fileId} (${res.status})`);
  }
}

export async function allocateExamFolder(
  token: string,
  rootFolderId: string,
  existingCodes: string[]
): Promise<{ folderCode: string; examFolderId: string }> {
  const subfolders = await listSubfolders(token, rootFolderId);
  let maxNum = 0;
  for (const name of [...existingCodes, ...subfolders.map((f) => f.name)]) {
    const match = /^Exam_(\d+)$/i.exec(String(name || '').trim());
    if (match) maxNum = Math.max(maxNum, Number(match[1]));
  }
  const folderCode = `Exam_${String(maxNum + 1).padStart(3, '0')}`;
  const examFolderId = await ensureFolder(token, folderCode, rootFolderId);
  return { folderCode, examFolderId };
}

/**
 * Ensures ONLY the dedicated Exams root folder exists on Google Drive for original uploaded documents.
 * Does NOT create or read exam-index.json or exam.json.
 */
export async function ensureExamsDriveStructure(token: string): Promise<ExamsDriveStructure> {
  if (cachedRootFolderId) return { rootFolderId: cachedRootFolderId };
  if (inFlightEnsure) return inFlightEnsure;

  inFlightEnsure = (async () => {
    const parentId =
      process.env.GOOGLE_DRIVE_EXAMS_PARENT_ID ||
      process.env.VITE_GOOGLE_DRIVE_VIDEOS_PARENT_ID ||
      null;
    const rootFolderId = await ensureFolder(token, 'الامتحانات', parentId);
    cachedRootFolderId = rootFolderId;
    return { rootFolderId };
  })().finally(() => {
    inFlightEnsure = null;
  });

  return inFlightEnsure;
}
