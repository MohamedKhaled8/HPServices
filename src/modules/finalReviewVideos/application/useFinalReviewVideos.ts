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
const SUBSCRIPTION_STORAGE_PREFIX = 'hp_final_review_sub_v2_';
const SUBSCRIPTION_WAITS_MS = [0, 2_000, 6_000];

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
  // The student each answer is about, so it never counts for another account on the same device.
  const [confirmedStudent, setConfirmedStudent] = useState('');
  const [checkedStudent, setCheckedStudent] = useState('');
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
    // One approval opens every video, so a "yes" is kept and the page opens at once next time.
    // A "no" is never kept: the approval may come a minute later.
    try {
      if (localStorage.getItem(storageKey) === 'yes') setConfirmedStudent(studentId);
    } catch {
      // storage blocked: the server's answer is enough
    }
    let cancelled = false;
    void (async () => {
      let ok: boolean | null = null;
      for (const wait of SUBSCRIPTION_WAITS_MS) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (cancelled) return;
        ok = await fetchFinalReviewSubscriptionFromServer();
        if (ok !== null) break;
      }
      if (cancelled) return;
      setCheckedStudent(studentId);
      if (ok === null) return;
      setConfirmedStudent(ok ? studentId : '');
      try {
        if (ok) localStorage.setItem(storageKey, 'yes');
        else localStorage.removeItem(storageKey);
      } catch {
        // ignore storage errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [needsServerCheck, studentId]);

  const access = useMemo(
    () => applyServerEntitlement(clientAccess, Boolean(studentId) && confirmedStudent === studentId),
    [clientAccess, confirmedStudent, studentId]
  );
  // Until the answer comes, the page says it is checking instead of telling a subscriber to subscribe.
  const isCheckingAccess = needsServerCheck && !access.isUnlocked && checkedStudent !== studentId;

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
    isCheckingAccess,
    lockedMessage,
    studentWatermark: student?.email || student?.fullNameArabic || student?.id || '',
  };
}
