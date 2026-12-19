import type { FinalReviewVideoCatalogItem } from './types.ts';

/** The student-safe video list (no Drive IDs), as kept in a backup copy. */
export interface FinalReviewCatalogSnapshot {
  items: FinalReviewVideoCatalogItem[];
  folders: string[];
}

export function serializeCatalogSnapshot(snapshot: FinalReviewCatalogSnapshot): string {
  return JSON.stringify({ items: snapshot.items, folders: snapshot.folders });
}

export function parseCatalogSnapshot(raw: string | null | undefined): FinalReviewCatalogSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { items?: unknown; folders?: unknown };
    if (!Array.isArray(parsed?.items)) return null;
    const folders = Array.isArray(parsed.folders)
      ? parsed.folders.map((f) => String(f || '').trim()).filter(Boolean)
      : [];
    return { items: parsed.items as FinalReviewVideoCatalogItem[], folders };
  } catch {
    return null;
  }
}
