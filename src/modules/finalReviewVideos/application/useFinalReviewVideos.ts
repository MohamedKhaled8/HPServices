import { useEffect, useMemo, useState } from 'react';
import { useStudent } from '../../../context/index.ts';
import {
  evaluateFinalReviewVideoAccess,
  filterPublishedFinalReviewVideos,
  getLockedVideoOverlayMessage,
} from '../domain/accessPolicy.ts';
import { FINAL_REVIEW_SERVICE_ID } from '../domain/constants.ts';
import { STATIC_PUBLIC_FINAL_REVIEW_VIDEOS } from '../domain/staticPublicVideos.ts';
import type { FinalReviewVideoCatalogItem } from '../domain/types.ts';
import { defaultFinalReviewVideosRepository } from '../infrastructure/finalReviewVideosRepository.ts';
import { toErrorMessage } from '../../../utils/errorMessage.ts';

export function useFinalReviewVideos(options?: {
  serviceId?: string;
  includeUnpublished?: boolean;
}) {
  const targetServiceId = options?.serviceId ?? FINAL_REVIEW_SERVICE_ID;
  const includeUnpublished = options?.includeUnpublished ?? false;

  const { student, isLoggedIn, isAdmin, serviceRequests } = useStudent();
  const [allVideos, setAllVideos] = useState<FinalReviewVideoCatalogItem[]>([]);
  const [savedFolders, setSavedFolders] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    setIsLoading(true);
    const unsub = defaultFinalReviewVideosRepository.subscribeCatalog(
      (items) => {
        setAllVideos(items);
        setIsLoading(false);
        setLoadError(null);
      },
      (err) => {
        if (STATIC_PUBLIC_FINAL_REVIEW_VIDEOS.length > 0) {
          setLoadError(null);
        } else {
          setLoadError(toErrorMessage(err, 'تعذر تحميل قائمة فيديوهات المراجعة النهائية.'));
        }
        setIsLoading(false);
      }
    );
    const unsubFolders = defaultFinalReviewVideosRepository.subscribeFolders((list) => {
      setSavedFolders(list);
    });
    return () => {
      unsub();
      unsubFolders();
    };
  }, []);

  const access = useMemo(
    () =>
      evaluateFinalReviewVideoAccess({
        serviceId: targetServiceId,
        isAuthenticated: Boolean(isLoggedIn && student?.id),
        isAdmin,
        serviceRequests,
      }),
    [targetServiceId, isLoggedIn, student?.id, isAdmin, serviceRequests]
  );

  const videos = useMemo(() => {
    if (access.reason === 'wrong_service') return [];
    const mergedMap = new Map<string, FinalReviewVideoCatalogItem>();
    for (const item of STATIC_PUBLIC_FINAL_REVIEW_VIDEOS) {
      mergedMap.set(item.id, item);
    }
    for (const item of allVideos) {
      mergedMap.set(item.id, item);
    }
    const merged = Array.from(mergedMap.values());
    if (includeUnpublished) return merged;
    return filterPublishedFinalReviewVideos(merged);
  }, [access.reason, allVideos, includeUnpublished]);

  const lockedMessage = useMemo(() => getLockedVideoOverlayMessage(access), [access]);

  const folders = useMemo(() => {
    const set = new Set<string>(savedFolders);
    for (const v of videos) {
      if (v.groupFolder?.trim()) set.add(v.groupFolder.trim());
    }
    return Array.from(set);
  }, [savedFolders, videos]);

  return {
    videos,
    folders,
    isLoading,
    loadError,
    access,
    lockedMessage,
    studentWatermark: student?.email || student?.fullNameArabic || student?.id || '',
  };
}
