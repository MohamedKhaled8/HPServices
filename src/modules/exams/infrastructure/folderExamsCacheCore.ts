import type { PublicExamSummary } from '../domain/types.ts';

/** How long a prefetched folder→exams map stays trustworthy (per browser tab). */
export const FOLDER_EXAMS_CACHE_TTL_MS = 10 * 60 * 1000;

export interface FolderExamsSnapshot {
  exams: PublicExamSummary[];
  /** True only while we genuinely do not know yet whether this folder has exams. */
  loading: boolean;
  /** True once the answer (exams or an explicit empty list) is known. */
  known: boolean;
}

export interface StoredFolderExamsPayload {
  savedAt: number;
  folders: Record<string, PublicExamSummary[]>;
}

/**
 * Pure snapshot selector. Returns a stable, comparable result so React's
 * useSyncExternalStore never loops: `known` prevents the old behaviour where the
 * "ابدأ الاختبار" button popped in only after the network reply.
 */
export function buildFolderExamsSnapshot(
  cached: PublicExamSummary[] | undefined,
  primed: boolean,
  emptyExams: PublicExamSummary[]
): FolderExamsSnapshot {
  if (cached) return { exams: cached, loading: false, known: true };
  if (primed) return { exams: emptyExams, loading: false, known: true };
  return { exams: emptyExams, loading: true, known: false };
}

export function isFolderExamsCacheFresh(
  savedAt: number,
  now: number = Date.now(),
  ttl: number = FOLDER_EXAMS_CACHE_TTL_MS
): boolean {
  if (!Number.isFinite(savedAt) || savedAt <= 0) return false;
  const age = now - savedAt;
  return age >= 0 && age < ttl;
}

export function parseStoredFolderExams(
  raw: string | null,
  now: number = Date.now(),
  ttl: number = FOLDER_EXAMS_CACHE_TTL_MS
): StoredFolderExamsPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredFolderExamsPayload> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.savedAt !== 'number' || !isFolderExamsCacheFresh(parsed.savedAt, now, ttl)) {
      return null;
    }
    const folders = parsed.folders;
    if (!folders || typeof folders !== 'object' || Array.isArray(folders)) return null;

    const cleanFolders: Record<string, PublicExamSummary[]> = {};
    for (const [folderId, value] of Object.entries(folders)) {
      const key = String(folderId || '').trim();
      if (!key || !Array.isArray(value)) continue;
      cleanFolders[key] = value.filter(
        (item) => item && typeof item === 'object' && typeof item.title === 'string'
      ) as PublicExamSummary[];
    }
    return { savedAt: parsed.savedAt, folders: cleanFolders };
  } catch {
    return null;
  }
}
