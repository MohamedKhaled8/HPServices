import type { PublicExamSummary } from '../domain/types.ts';
import { examsApiClient } from './examsApiClient.ts';
import {
  buildFolderExamsSnapshot,
  parseStoredFolderExams,
  type FolderExamsSnapshot,
} from './folderExamsCacheCore.ts';

const STORAGE_KEY = 'hp_folder_exams_v1';

const EMPTY_EXAMS: PublicExamSummary[] = [];
const EMPTY_SNAPSHOT: FolderExamsSnapshot = { exams: EMPTY_EXAMS, loading: false, known: true };

let primed = false;
let primedAt = 0;
let primePromise: Promise<void> | null = null;

const examsByFolder = new Map<string, PublicExamSummary[]>();
const snapshotByFolder = new Map<string, FolderExamsSnapshot>();
const listeners = new Map<string, Set<() => void>>();
const inFlightFolders = new Set<string>();

function safeSessionStorage(): Storage | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    return sessionStorage;
  } catch {
    return null;
  }
}

function buildSnapshot(folderId: string): FolderExamsSnapshot {
  return buildFolderExamsSnapshot(examsByFolder.get(folderId), primed, EMPTY_EXAMS);
}

/**
 * Returns a stable snapshot object: only replaced when the state actually changes.
 * This is required by useSyncExternalStore to avoid render loops.
 */
export function getFolderExamsSnapshot(folderId: string): FolderExamsSnapshot {
  const cleanFolderId = String(folderId || '').trim();
  if (!cleanFolderId) return EMPTY_SNAPSHOT;

  const next = buildSnapshot(cleanFolderId);
  const current = snapshotByFolder.get(cleanFolderId);
  if (
    current &&
    current.exams === next.exams &&
    current.loading === next.loading &&
    current.known === next.known
  ) {
    return current;
  }
  snapshotByFolder.set(cleanFolderId, next);
  return next;
}

function notify(folderId?: string) {
  if (folderId) {
    const targets = listeners.get(folderId);
    if (targets) targets.forEach((listener) => listener());
    return;
  }
  for (const folderListeners of listeners.values()) {
    folderListeners.forEach((listener) => listener());
  }
}

export function subscribeFolderExams(folderId: string, listener: () => void): () => void {
  const cleanFolderId = String(folderId || '').trim();
  if (!cleanFolderId) return () => {};

  const set = listeners.get(cleanFolderId) || new Set<() => void>();
  set.add(listener);
  listeners.set(cleanFolderId, set);

  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(cleanFolderId);
  };
}

function applyFoldersMap(folders: Record<string, PublicExamSummary[]> | undefined) {
  examsByFolder.clear();
  if (!folders) return;
  for (const [folderId, list] of Object.entries(folders)) {
    const cleanFolderId = String(folderId || '').trim();
    if (!cleanFolderId || !Array.isArray(list)) continue;
    examsByFolder.set(cleanFolderId, list);
  }
}

function persistFoldersMap() {
  const storage = safeSessionStorage();
  if (!storage) return;
  try {
    const folders: Record<string, PublicExamSummary[]> = {};
    for (const [folderId, list] of examsByFolder) folders[folderId] = list;
    storage.setItem(STORAGE_KEY, JSON.stringify({ savedAt: primedAt, folders }));
  } catch {
    // Storage full/unavailable: the in-memory cache still keeps the UI instant.
  }
}

/**
 * Loads every folder's published exams in ONE request and caches them for the whole
 * tab. Falls back silently so callers can still fetch a single folder on demand.
 */
export function primeFolderExams(options?: { force?: boolean }): Promise<void> {
  const force = options?.force === true;
  if (!force && primed) return Promise.resolve();
  if (primePromise) return primePromise;

  if (!force) {
    const stored = parseStoredFolderExams(safeSessionStorage()?.getItem(STORAGE_KEY) ?? null);
    if (stored) {
      applyFoldersMap(stored.folders);
      primed = true;
      primedAt = stored.savedAt;
      notify();
      return Promise.resolve();
    }
  }

  primePromise = examsApiClient
    .listByFolders()
    .then((res) => {
      applyFoldersMap(res?.folders);
      primed = true;
      primedAt = Date.now();
      persistFoldersMap();
      notify();
    })
    .catch(() => {
      // Keep `primed` false: the hook will fall back to the single-folder endpoint.
    })
    .finally(() => {
      primePromise = null;
    });

  return primePromise;
}

/**
 * Ensures a folder has a known answer. No-op when the folder is already cached or
 * when the batch prefetch has already proven the folder has no exams.
 */
export async function ensureFolderExams(folderId: string): Promise<void> {
  const cleanFolderId = String(folderId || '').trim();
  if (!cleanFolderId) return;
  if (examsByFolder.has(cleanFolderId)) return;

  if (!primed) {
    await primeFolderExams();
    if (examsByFolder.has(cleanFolderId)) {
      notify(cleanFolderId);
      return;
    }
  }

  if (inFlightFolders.has(cleanFolderId)) return;
  inFlightFolders.add(cleanFolderId);

  try {
    const res = await examsApiClient.getByFolder(cleanFolderId);
    const list = Array.isArray(res?.exams) ? res.exams : res?.exam ? [res.exam] : [];
    examsByFolder.set(cleanFolderId, list);
    persistFoldersMap();
    primedAt = Date.now();
    notify(cleanFolderId);
  } catch {
    // Network/API failure: leave the folder unknown so a later attempt can retry.
  } finally {
    inFlightFolders.delete(cleanFolderId);
  }
}

/** Allows an admin action (link/publish) to force a refresh on next view. */
export function invalidateFolderExamsCache(): void {
  primed = false;
  primedAt = 0;
  primePromise = null;
  examsByFolder.clear();
  snapshotByFolder.clear();
  safeSessionStorage()?.removeItem(STORAGE_KEY);
  notify();
}
