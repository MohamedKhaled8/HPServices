import { useEffect, useMemo, useState } from 'react';
import { useStudent } from '../../../context/index.ts';
import {
  evaluateFinalReviewVideoAccess,
  filterPublishedFinalReviewVideos,
  getLockedVideoOverlayMessage,
} from '../domain/accessPolicy.ts';
import { FINAL_REVIEW_SERVICE_ID } from '../domain/constants.ts';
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
        setLoadError(toErrorMessage(err, 'تعذر تحميل قائمة فيديوهات المراجعة النهائية.'));
        setIsLoading(false);
      }
    );
    return () => unsub();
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
    if (includeUnpublished) return allVideos;
    return filterPublishedFinalReviewVideos(allVideos);
  }, [access.reason, allVideos, includeUnpublished]);

  const lockedMessage = useMemo(() => getLockedVideoOverlayMessage(access), [access]);

  return {
    videos,
    isLoading,
    loadError,
    access,
    lockedMessage,
    studentWatermark: student?.email || student?.fullNameArabic || student?.id || '',
  };
}
