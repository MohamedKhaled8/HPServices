import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import { ref as rtdbRef, set as rtdbSet, remove as rtdbRemove } from 'firebase/database';
import { db, rtdb } from '../../../config/firebase.ts';
import {
  FINAL_REVIEW_SERVICE_ID,
  FINAL_REVIEW_SERVICE_KEY,
  FINAL_REVIEW_VIDEOS_CONFIG_COLLECTION,
  FINAL_REVIEW_VIDEOS_CONFIG_DOC,
  FINAL_REVIEW_VIDEO_SOURCES_COLLECTION,
} from '../domain/constants.ts';
import { STATIC_PUBLIC_FINAL_REVIEW_VIDEOS } from '../domain/staticPublicVideos.ts';
import type {
  FinalReviewVideoCatalogItem,
  FinalReviewVideoSourceRecord,
} from '../domain/types.ts';

export interface IFinalReviewVideosRepository {
  subscribeCatalog(
    onUpdate: (items: FinalReviewVideoCatalogItem[]) => void,
    onError?: (error: Error) => void
  ): () => void;
  saveVideoRecord(
    catalogItem: FinalReviewVideoCatalogItem,
    sourceRecord: FinalReviewVideoSourceRecord
  ): Promise<void>;
  updateVideoCatalogItem(
    videoId: string,
    patch: Partial<Pick<FinalReviewVideoCatalogItem, 'title' | 'description' | 'isPublished' | 'isPublic' | 'order' | 'groupFolder'>>
  ): Promise<void>;
  subscribeFolders(onUpdate: (folders: string[]) => void, onError?: (error: Error) => void): () => void;
  createFolder(folderName: string): Promise<void>;
  renameFolder(oldName: string, newName: string): Promise<void>;
  deleteFolder(folderName: string): Promise<void>;
  deleteVideoRecord(videoId: string): Promise<string | null>;
  getVideoSourceForAdmin(videoId: string): Promise<FinalReviewVideoSourceRecord | null>;
}

interface CatalogDocShape {
  serviceId: string;
  serviceKey: string;
  items?: FinalReviewVideoCatalogItem[];
  folders?: string[];
  updatedAt?: unknown;
}

function sanitizeForFirestore<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  // Preserve non-plain objects such as Firestore serverTimestamp() sentinels
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === undefined) continue;
    sanitized[key] = sanitizeForFirestore(entry);
  }
  return sanitized as T;
}

function normalizeCatalogItems(raw: unknown): FinalReviewVideoCatalogItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is FinalReviewVideoCatalogItem =>
        Boolean(item) &&
        typeof item === 'object' &&
        String((item as FinalReviewVideoCatalogItem).serviceId) === FINAL_REVIEW_SERVICE_ID &&
        (item as FinalReviewVideoCatalogItem).serviceKey === FINAL_REVIEW_SERVICE_KEY
    )
    .map((item) => sanitizeForFirestore(item))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || b.createdAt.localeCompare(a.createdAt));
}

const RTDB_CACHE_PREFIX = 'finalReview_cache';

async function syncRtdbPublicMap(items: FinalReviewVideoCatalogItem[]): Promise<void> {
  try {
    const publicMap: Record<string, boolean> = {};
    for (const item of items) {
      if (item?.id && item.isPublic === true) {
        publicMap[item.id] = true;
      }
    }
    await rtdbSet(rtdbRef(rtdb, `${RTDB_CACHE_PREFIX}/publicVideos`), publicMap);
  } catch {
    // non-fatal mirror
  }
}

async function syncRtdbSource(videoId: string, driveFileId: string): Promise<void> {
  try {
    await rtdbSet(rtdbRef(rtdb, `${RTDB_CACHE_PREFIX}/sources/${videoId}`), {
      driveFileId,
      updatedAt: Date.now(),
    });
  } catch {
    // non-fatal mirror
  }
}

async function removeRtdbVideoCache(videoId: string): Promise<void> {
  try {
    await Promise.all([
      rtdbRemove(rtdbRef(rtdb, `${RTDB_CACHE_PREFIX}/sources/${videoId}`)),
      rtdbRemove(rtdbRef(rtdb, `${RTDB_CACHE_PREFIX}/publicVideos/${videoId}`)),
    ]);
  } catch {
    // non-fatal mirror
  }
}

export class FirestoreFinalReviewVideosRepository implements IFinalReviewVideosRepository {
  private getCatalogDocRef() {
    return doc(db, FINAL_REVIEW_VIDEOS_CONFIG_COLLECTION, FINAL_REVIEW_VIDEOS_CONFIG_DOC);
  }

  private getSourceDocRef(videoId: string) {
    return doc(db, FINAL_REVIEW_VIDEO_SOURCES_COLLECTION, videoId);
  }

  public subscribeCatalog(
    onUpdate: (items: FinalReviewVideoCatalogItem[]) => void,
    onError?: (error: Error) => void
  ): () => void {
    return onSnapshot(
      this.getCatalogDocRef(),
      (snap) => {
        if (!snap.exists()) {
          onUpdate([]);
          return;
        }
        const data = snap.data() as CatalogDocShape;
        onUpdate(normalizeCatalogItems(data?.items));
      },
      (err) => {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    );
  }

  public async saveVideoRecord(
    catalogItem: FinalReviewVideoCatalogItem,
    sourceRecord: FinalReviewVideoSourceRecord
  ): Promise<void> {
    if (
      catalogItem.serviceId !== FINAL_REVIEW_SERVICE_ID ||
      catalogItem.serviceKey !== FINAL_REVIEW_SERVICE_KEY ||
      sourceRecord.serviceId !== FINAL_REVIEW_SERVICE_ID
    ) {
      throw new Error('نطاق الفيديو يجب أن يكون حصرياً لخدمة المراجعة النهائية.');
    }

    // 1. Persist protected Drive source reference (Admin/Backend only)
    await setDoc(
      this.getSourceDocRef(sourceRecord.videoId),
      sanitizeForFirestore({
        ...sourceRecord,
        updatedAtServer: serverTimestamp(),
      })
    );

    // 2. Persist student-safe catalog metadata (no Drive IDs or raw links)
    const catalogRef = this.getCatalogDocRef();
    const snap = await getDoc(catalogRef);
    const existingItems = snap.exists()
      ? normalizeCatalogItems((snap.data() as CatalogDocShape)?.items)
      : [];

    const nextItems = [
      catalogItem,
      ...existingItems.filter((item) => item.id !== catalogItem.id),
    ];

    await setDoc(
      catalogRef,
      sanitizeForFirestore({
        serviceId: FINAL_REVIEW_SERVICE_ID,
        serviceKey: FINAL_REVIEW_SERVICE_KEY,
        items: nextItems,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );

    void Promise.all([
      syncRtdbSource(sourceRecord.videoId, sourceRecord.driveFileId),
      syncRtdbPublicMap(nextItems),
    ]);
  }

  public subscribeFolders(
    onUpdate: (folders: string[]) => void,
    onError?: (error: Error) => void
  ): () => void {
    return onSnapshot(
      this.getCatalogDocRef(),
      (snap) => {
        if (!snap.exists()) {
          onUpdate([]);
          return;
        }
        const data = snap.data() as CatalogDocShape;
        const list = Array.isArray(data?.folders)
          ? Array.from(new Set(data.folders.map((f) => String(f || '').trim()).filter(Boolean)))
          : [];
        onUpdate(list);
      },
      // On an error keep the folders already shown (from a saved copy or the server).
      (err) => onError?.(err instanceof Error ? err : new Error(String(err)))
    );
  }

  public async createFolder(folderName: string): Promise<void> {
    const clean = folderName.trim();
    if (!clean) return;
    const catalogRef = this.getCatalogDocRef();
    const snap = await getDoc(catalogRef);
    const data = snap.exists() ? (snap.data() as CatalogDocShape) : undefined;
    const existing = Array.isArray(data?.folders)
      ? data!.folders.map((f) => String(f || '').trim()).filter(Boolean)
      : [];
    if (existing.includes(clean)) return;

    await setDoc(
      catalogRef,
      sanitizeForFirestore({
        serviceId: FINAL_REVIEW_SERVICE_ID,
        serviceKey: FINAL_REVIEW_SERVICE_KEY,
        folders: [...existing, clean],
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );
  }

  public async renameFolder(oldName: string, newName: string): Promise<void> {
    const from = oldName.trim();
    const to = newName.trim();
    if (!from || !to || from === to) return;

    const catalogRef = this.getCatalogDocRef();
    const snap = await getDoc(catalogRef);
    const data = snap.exists() ? (snap.data() as CatalogDocShape) : undefined;
    const existingFolders = Array.isArray(data?.folders)
      ? data!.folders.map((f) => String(f || '').trim()).filter(Boolean)
      : [];
    const nextFolders = Array.from(
      new Set(existingFolders.map((f) => (f === from ? to : f)).concat(existingFolders.includes(from) ? [] : [to]))
    );
    const existingItems = normalizeCatalogItems(data?.items);
    const nextItems = existingItems.map((item) =>
      item.groupFolder === from ? { ...item, groupFolder: to, updatedAt: new Date().toISOString() } : item
    );

    for (const staticItem of STATIC_PUBLIC_FINAL_REVIEW_VIDEOS) {
      if (staticItem.groupFolder === from && !nextItems.some((item) => item.id === staticItem.id)) {
        nextItems.unshift({ ...staticItem, groupFolder: to, updatedAt: new Date().toISOString() });
      }
    }

    await setDoc(
      catalogRef,
      sanitizeForFirestore({
        serviceId: FINAL_REVIEW_SERVICE_ID,
        serviceKey: FINAL_REVIEW_SERVICE_KEY,
        folders: nextFolders,
        items: nextItems,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );
  }

  public async deleteFolder(folderName: string): Promise<void> {
    const clean = folderName.trim();
    if (!clean) return;
    const catalogRef = this.getCatalogDocRef();
    const snap = await getDoc(catalogRef);
    if (!snap.exists()) return;
    const data = snap.data() as CatalogDocShape;
    const existingFolders = Array.isArray(data?.folders)
      ? data.folders.map((f) => String(f || '').trim()).filter((f) => f && f !== clean)
      : [];
    const existingItems = normalizeCatalogItems(data?.items).map((item) => {
      if (item.groupFolder !== clean) return item;
      const { groupFolder: _removed, ...rest } = item;
      return rest;
    });

    await setDoc(
      catalogRef,
      sanitizeForFirestore({
        serviceId: FINAL_REVIEW_SERVICE_ID,
        serviceKey: FINAL_REVIEW_SERVICE_KEY,
        folders: existingFolders,
        items: existingItems,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );
  }

  public async updateVideoCatalogItem(
    videoId: string,
    patch: Partial<Pick<FinalReviewVideoCatalogItem, 'title' | 'description' | 'isPublished' | 'isPublic' | 'order' | 'groupFolder'>>
  ): Promise<void> {
    const catalogRef = this.getCatalogDocRef();
    const snap = await getDoc(catalogRef);
    const data = snap.exists() ? (snap.data() as CatalogDocShape) : undefined;
    const existingItems = normalizeCatalogItems(data?.items);
    const nowIso = new Date().toISOString();

    const applyPatch = (item: FinalReviewVideoCatalogItem): FinalReviewVideoCatalogItem => {
      const merged: FinalReviewVideoCatalogItem = {
        ...item,
        ...patch,
        updatedAt: nowIso,
      };
      if ('groupFolder' in patch && !patch.groupFolder) {
        delete merged.groupFolder;
      }
      return merged;
    };

    let nextItems: FinalReviewVideoCatalogItem[];
    if (existingItems.some((item) => item.id === videoId)) {
      nextItems = existingItems.map((item) => (item.id === videoId ? applyPatch(item) : item));
    } else {
      const staticMatch = STATIC_PUBLIC_FINAL_REVIEW_VIDEOS.find((item) => item.id === videoId);
      if (!staticMatch) return;
      nextItems = [applyPatch(staticMatch), ...existingItems];
    }

    await setDoc(
      catalogRef,
      sanitizeForFirestore({
        serviceId: FINAL_REVIEW_SERVICE_ID,
        serviceKey: FINAL_REVIEW_SERVICE_KEY,
        items: nextItems,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );

    void syncRtdbPublicMap(nextItems);
  }

  public async deleteVideoRecord(videoId: string): Promise<string | null> {
    let driveFileId: string | null = null;
    try {
      const sourceSnap = await getDoc(this.getSourceDocRef(videoId));
      if (sourceSnap.exists()) {
        const data = sourceSnap.data() as FinalReviewVideoSourceRecord;
        driveFileId = data?.driveFileId || null;
      }
    } catch {
      // ignore read failure and proceed with cleanup
    }

    const catalogRef = this.getCatalogDocRef();
    const snap = await getDoc(catalogRef);
    if (snap.exists()) {
      const existingItems = normalizeCatalogItems((snap.data() as CatalogDocShape)?.items);
      const nextItems = existingItems.filter((item) => item.id !== videoId);
      await setDoc(
        catalogRef,
        sanitizeForFirestore({
          serviceId: FINAL_REVIEW_SERVICE_ID,
          serviceKey: FINAL_REVIEW_SERVICE_KEY,
          items: nextItems,
          updatedAt: serverTimestamp(),
        }),
        { merge: true }
      );
    }

    await deleteDoc(this.getSourceDocRef(videoId)).catch(() => {});
    void removeRtdbVideoCache(videoId);
    return driveFileId;
  }

  public async getVideoSourceForAdmin(
    videoId: string
  ): Promise<FinalReviewVideoSourceRecord | null> {
    const snap = await getDoc(this.getSourceDocRef(videoId));
    if (!snap.exists()) return null;
    return snap.data() as FinalReviewVideoSourceRecord;
  }
}

export const defaultFinalReviewVideosRepository = new FirestoreFinalReviewVideosRepository();
