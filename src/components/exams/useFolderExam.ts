import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { PublicExamSummary } from '../../modules/exams/domain/types.ts';
import {
  ensureFolderExams,
  getFolderExamsSnapshot,
  subscribeFolderExams,
} from '../../modules/exams/infrastructure/folderExamsCache.ts';

/**
 * Reads a folder's exams from the shared prefetched cache.
 *
 * Previously this hook started its request only when a folder was opened, so the
 * "ابدأ الاختبار" button appeared seconds after the page/video card was already
 * rendered. Now the answer is prefetched for every folder and exposed synchronously;
 * `loadingFolderExams` is only true while the answer is genuinely unknown.
 */
export function useFolderExams(folderId: string | null): {
  folderExams: PublicExamSummary[];
  loadingFolderExams: boolean;
} {
  const cleanFolderId = folderId ? folderId.trim() : '';

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!cleanFolderId) return () => {};
      return subscribeFolderExams(cleanFolderId, listener);
    },
    [cleanFolderId]
  );

  const getSnapshot = useCallback(
    () => getFolderExamsSnapshot(cleanFolderId),
    [cleanFolderId]
  );

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!cleanFolderId) return;
    void ensureFolderExams(cleanFolderId);
  }, [cleanFolderId]);

  return {
    folderExams: snapshot.exams,
    loadingFolderExams: snapshot.loading,
  };
}
