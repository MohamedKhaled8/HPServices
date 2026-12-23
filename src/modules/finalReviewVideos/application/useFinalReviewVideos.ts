import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudent } from '../../../context/index.ts';
import {
  applyServerEntitlement,
  evaluateFinalReviewVideoAccess,
  filterPublishedFinalReviewVideos,
  getLockedVideoOverlayMessage,
} from '../domain/accessPolicy.ts';
import { parseCatalogSnapshot, serializeCatalogSnapshot } from '../domain/catalogSnapshot.ts';
import { FINAL_REVIEW_SERVICE_ID } from '../domain/constants.ts';
import { STATIC_PUBLIC_FINAL_REVIEW_VIDEOS } from '../domain/staticPublicVideos.ts';
import type { FinalReviewVideoCatalogItem } from '../domain/types.ts';
import { defaultFinalReviewVideosRepository } from '../infrastructure/finalReviewVideosRepository.ts';
import { fetchFinalReviewSubscriptionFromServer } from '../infrastructure/videoAccessClient.ts';

/** Last video list a student saw, so the page opens at once and still opens when the server is unavailable. */
const CATALOG_STORAGE_KEY = 'hp_final_review_catalog_v1';
const SUBSCRIPTION_STORAGE_PREFIX = 'hp_final_review_sub_v1_';
const SUBSCRIPTION_RECHECK_MS = 10 * 60 * 1000;

function readSavedCatalog() {
  try {
    return parseCatalogSnapshot(localStorage.getItem(CATALOG_STORAGE_KEY));
  } catch {
    return null;
  }
}

function saveCatalog(items: FinalReviewVideoCatalogItem[], folders: string[]) {
  try {
    localStorage.setItem(
      CATALOG_STORAGE_KEY,
      serializeCatalogSnapshot({ items: filterPublishedFinalReviewVideos(items), folders })
    );
  } catch {
    // storage full or blocked: the live list still works
  }
}

export function useFinalReviewVideos(options?: {
  serviceId?: string;
  includeUnpublished?: boolean;
}) {
  const targetServiceId = options?.serviceId ?? FINAL_REVIEW_SERVICE_ID;
  const includeUnpublished = options?.includeUnpublished ?? false;
  // Admins manage unpublished videos too, so they never use the saved student copy.
  const useSavedCopy = !includeUnpublished;

  const { student, isLoggedIn, isAdmin, serviceRequests } = useStudent();
  const saved = useMemo(() => (useSavedCopy ? readSavedCatalog() : null), [useSavedCopy]);
  const [allVideos, setAllVideos] = useState<FinalReviewVideoCatalogItem[]>(saved?.items ?? []);
  const [savedFolders, setSavedFolders] = useState<string[]>(saved?.folders ?? []);
  const [isLoading, setIsLoading] = useState<boolean>(!saved);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [serverConfirmedSubscription, setServerConfirmedSubscription] = useState(false);
  const hasListRef = useRef(Boolean(saved));

  useEffect(
    () =>
      defaultFinalReviewVideosRepository.subscribeLibrary(
        { includeUnpublished },
        ({ items, folders }) => {
          hasListRef.current = true;
          setAllVideos(items);
          setSavedFolders(folders);
          setIsLoading(false);
          setLoadError(null);
          if (useSavedCopy) saveCatalog(items, folders);
        },
        (err) => {
          setIsLoading(false);
          // A list already on screen stays; the next refresh brings the new one.
          if (!hasListRef.current) setLoadError(err.message);
        }
      ),
    [includeUnpublished, useSavedCopy]
  );

  const clientAccess = useMemo(
    () =>
      evaluateFinalReviewVideoAccess({
        serviceId: targetServiceId,
        isAuthenticated: Boolean(isLoggedIn && student?.id),
        isAdmin,
        serviceRequests,
      }),
    [targetServiceId, isLoggedIn, student?.id, isAdmin, serviceRequests]
  );

  // The student's requests come from Firestore; when they say "locked", ask the server's
  // backup too (no Firestore cost), so an approved student is not locked out by a quota outage.
  const needsServerCheck =
    clientAccess.isAuthenticated && !clientAccess.isUnlocked && clientAccess.reason !== 'wrong_service';
  const studentId = student?.id || '';
  useEffect(() => {
    if (!needsServerCheck || !studentId) return;
    const storageKey = `${SUBSCRIPTION_STORAGE_PREFIX}${studentId}`;
    try {
      const cached = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as { ok?: boolean; at?: number } | null;
      if (cached && Date.now() - Number(cached.at || 0) < SUBSCRIPTION_RECHECK_MS) {
        setServerConfirmedSubscription(Boolean(cached.ok));
        return;
      }
    } catch {
      // ignore a broken cache entry
    }
    let cancelled = false;
    void fetchFinalReviewSubscriptionFromServer().then((ok) => {
      // No answer is not a "no": keep nothing, so the next visit asks again.
      if (cancelled || ok === null) return;
      setServerConfirmedSubscription(ok);
      try {
        sessionStorage.setItem(storageKey, JSON.stringify({ ok, at: Date.now() }));
      } catch {
        // ignore storage errors
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsServerCheck, studentId]);

  const access = useMemo(
    () => applyServerEntitlement(clientAccess, serverConfirmedSubscription),
    [clientAccess, serverConfirmedSubscription]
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
