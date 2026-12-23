import { auth } from '../../../config/firebase.ts';
import { getGoogleDriveAccessToken } from '../../../services/googleDriveService.ts';
import type {
  AdminAttemptRecord,
  ExamDocument,
  ExamIndexEntry,
  ExamQuestion,
  ExamSettings,
  ExamSubmissionResult,
  PublicExamSummary,
  StudentAttemptSummary,
  StudentExamPayload,
} from '../domain/types.ts';

async function getAuthHeaders(withAuth = true): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (withAuth && auth.currentUser) {
    const token = await auth.currentUser.getIdToken();
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', ...init });
  const rawText = await res.text();
  let data: any = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    const fallback = rawText.trim()
      ? `HTTP ${res.status}: ${rawText.slice(0, 180)}`
      : `تعذر الاتصال بخادم الامتحانات (HTTP ${res.status})`;
    const err = new Error(data?.error || fallback) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export async function uploadOriginalExamToDrive(file: File, examFolderId: string): Promise<string> {
  const token = await getGoogleDriveAccessToken(15000);
  const metadata = JSON.stringify({
    name: file.name,
    parents: [examFolderId],
  });

  const form = new FormData();
  form.append('metadata', new Blob([metadata], { type: 'application/json' }));
  form.append('file', file);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    }
  );
  if (!res.ok) {
    throw new Error(`فشل رفع الملف الأصلي إلى Google Drive (${res.status})`);
  }
  const data = (await res.json()) as { id: string };
  return data.id;
}

export const examsApiClient = {
  async listAdmin(): Promise<{ exams: ExamIndexEntry[] }> {
    const headers = await getAuthHeaders(true);
    const data = await requestJson<{
      exams: ExamIndexEntry[];
    }>('/api/exams?action=listAdmin', { method: 'GET', headers });
    return { exams: data.exams };
  },

  async allocateFolder(): Promise<{ folderCode: string; examFolderId: string }> {
    const headers = await getAuthHeaders(true);
    return requestJson<{ folderCode: string; examFolderId: string }>(
      '/api/exams?action=allocateFolder',
      { method: 'POST', headers, body: JSON.stringify({}) }
    );
  },

  async getAdminExam(examId: string): Promise<ExamDocument> {
    const headers = await getAuthHeaders(true);
    const data = await requestJson<{ exam: ExamDocument }>(
      `/api/exams?action=getAdminExam&examId=${encodeURIComponent(examId)}`,
      { method: 'GET', headers }
    );
    return data.exam;
  },

  async createExam(input: {
    title: string;
    folderCode?: string;
    examFolderId?: string;
    sourceFileName: string;
    sourceFileType: string;
    originalFileId: string;
    questions: ExamQuestion[];
    parseWarnings: string[];
    isPublished?: boolean;
    settings?: ExamSettings;
  }): Promise<ExamDocument> {
    const headers = await getAuthHeaders(true);
    const data = await requestJson<{ exam: ExamDocument }>('/api/exams?action=createExam', {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    });
    return data.exam;
  },

  async updateExam(
    examId: string,
    patch: Partial<Pick<ExamDocument, 'title' | 'isPublished' | 'questions'>>,
    expectedUpdatedAt?: string
  ): Promise<ExamDocument> {
    const headers = await getAuthHeaders(true);
    const data = await requestJson<{ exam: ExamDocument }>('/api/exams?action=updateExam', {
      method: 'POST',
      headers,
      body: JSON.stringify({ examId, patch, expectedUpdatedAt }),
    });
    return data.exam;
  },

  async linkFolder(
    examId: string,
    folderId: string | null,
    folderName: string | null
  ): Promise<ExamIndexEntry[]> {
    const headers = await getAuthHeaders(true);
    const data = await requestJson<{ exams: ExamIndexEntry[] }>('/api/exams?action=linkFolder', {
      method: 'POST',
      headers,
      body: JSON.stringify({ examId, folderId, folderName }),
    });
    return data.exams;
  },

  async deleteExam(examId: string): Promise<ExamIndexEntry[]> {
    const headers = await getAuthHeaders(true);
    const data = await requestJson<{ exams: ExamIndexEntry[] }>('/api/exams?action=deleteExam', {
      method: 'POST',
      headers,
      body: JSON.stringify({ examId }),
    });
    return data.exams;
  },

  async getByFolder(
    folderId: string
  ): Promise<{ hasExam: boolean; exams: PublicExamSummary[]; exam: PublicExamSummary | null }> {
    return requestJson<{ hasExam: boolean; exams: PublicExamSummary[]; exam: PublicExamSummary | null }>(
      `/api/exams?action=getByFolder&folderId=${encodeURIComponent(folderId)}`,
      { method: 'GET' }
    );
  },

  /**
   * Fetches every published exam grouped by its linked video folder in one request.
   * Used to warm the student UI so the "ابدأ الاختبار" button is visible immediately.
   */
  async listByFolders(): Promise<{ folders: Record<string, PublicExamSummary[]> }> {
    return requestJson<{ folders: Record<string, PublicExamSummary[]> }>(
      '/api/exams?action=listByFolders',
      { method: 'GET' }
    );
  },

  async getForTaking(examId: string): Promise<StudentExamPayload> {
    const headers = await getAuthHeaders(true);
    const data = await requestJson<{ exam: StudentExamPayload }>(
      `/api/exams?action=getForTaking&examId=${encodeURIComponent(examId)}`,
      { method: 'GET', headers }
    );
    return data.exam;
  },

  async submit(
    examId: string,
    answers: Record<string, string[]>,
    submissionId?: string
  ): Promise<ExamSubmissionResult> {
    const headers = await getAuthHeaders(true);
    const data = await requestJson<{ result: ExamSubmissionResult }>('/api/exams?action=submit', {
      method: 'POST',
      headers,
      body: JSON.stringify({ examId, answers, submissionId }),
    });
    return data.result;
  },

  async getMyAttempts(examId?: string): Promise<StudentAttemptSummary[]> {
    const headers = await getAuthHeaders(true);
    const q = examId ? `&examId=${encodeURIComponent(examId)}` : '';
    const data = await requestJson<{ attempts: StudentAttemptSummary[] }>(
      `/api/exams?action=myAttempts${q}`,
      { method: 'GET', headers }
    );
    return data.attempts;
  },

  async listAdminAttempts(filters?: {
    examId?: string;
    studentId?: string;
    videoFolderKey?: string;
  }): Promise<AdminAttemptRecord[]> {
    const headers = await getAuthHeaders(true);
    const params = new URLSearchParams({ action: 'listAttempts' });
    if (filters?.examId) params.set('examId', filters.examId);
    if (filters?.studentId) params.set('studentId', filters.studentId);
    if (filters?.videoFolderKey) params.set('videoFolderKey', filters.videoFolderKey);
    const data = await requestJson<{ attempts: AdminAttemptRecord[] }>(
      `/api/exams?${params.toString()}`,
      { method: 'GET', headers }
    );
    return data.attempts;
  },
};
