import { STATIC_PUBLIC_FINAL_REVIEW_VIDEOS } from '../domain/staticPublicVideos.ts';
import type { FinalReviewCatalogSnapshot } from '../domain/catalogSnapshot.ts';
import type {
  FinalReviewVideoCatalogItem,
  FinalReviewVideoSourceRecord,
} from '../domain/types.ts';
import { requestVideoLibrary } from './videoAccessClient.ts';

export interface IFinalReviewVideosRepository {
  /** The list now, then again whenever it changes. Admins also get unpublished videos. */
  subscribeLibrary(
    options: { includeUnpublished: boolean },
    onUpdate: (library: FinalReviewCatalogSnapshot) => void,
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
  createFolder(folderName: string): Promise<void>;
  renameFolder(oldName: string, newName: string): Promise<void>;
  deleteFolder(folderName: string): Promise<void>;
  /** Returns the Drive file id of the removed video, so its file can be deleted too. */
  deleteVideoRecord(videoId: string): Promise<string | null>;
}

const REFRESH_MS = 2 * 60 * 1000;
const MIN_GAP_MS = 20 * 1000;
/** While a new video is being converted, the dashboard asks more often, so students get it as soon as it is ready. */
const PREPARING_REFRESH_MS = 25 * 1000;

/**
 * The video list, kept by the site's server in Supabase. Firestore is not involved, so its daily
 * limit cannot stop an upload or hide a video.
 */
class ServerFinalReviewVideosRepository implements IFinalReviewVideosRepository {
  private readonly adminListeners = new Set<(library: FinalReviewCatalogSnapshot) => void>();

  public subscribeLibrary(
    { includeUnpublished }: { includeUnpublished: boolean },
    onUpdate: (library: FinalReviewCatalogSnapshot) => void,
    onError?: (error: Error) => void
  ): () => void {
    let stopped = false;
    let askedAt = 0;
    // An answer that was already on its way when the dashboard changed the list is out of date.
    let updates = 0;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const receive = (library: FinalReviewCatalogSnapshot) => {
      updates += 1;
      clearTimeout(soon);
      if (library.items.some((item) => item.preparing === 'running')) soon = setTimeout(refresh, PREPARING_REFRESH_MS);
      onUpdate(library);
    };
    const refresh = async () => {
      if (document.hidden || Date.now() - askedAt < MIN_GAP_MS) return;
      askedAt = Date.now();
      const seen = updates;
      try {
        const library = await requestVideoLibrary(includeUnpublished ? 'library' : 'catalog');
        if (!stopped && seen === updates) receive(library);
      } catch (err) {
        askedAt = 0;
        if (!stopped) onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    };

    if (includeUnpublished) this.adminListeners.add(receive);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    const timer = setInterval(refresh, REFRESH_MS);
    void refresh();
    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(soon);
      this.adminListeners.delete(receive);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }

  private async change(action: string, body: Record<string, unknown>): Promise<string | null> {
    const { items, folders, driveFileId } = await requestVideoLibrary(action, body);
    this.adminListeners.forEach((listener) => listener({ items, folders }));
    return driveFileId ?? null;
  }

  public async saveVideoRecord(
    item: FinalReviewVideoCatalogItem,
    source: FinalReviewVideoSourceRecord
  ): Promise<void> {
    await this.change('saveVideo', { item, source });
  }

  public async updateVideoCatalogItem(
    videoId: string,
    patch: Partial<Pick<FinalReviewVideoCatalogItem, 'title' | 'description' | 'isPublished' | 'isPublic' | 'order' | 'groupFolder'>>
  ): Promise<void> {
    await this.change('updateVideo', {
      videoId,
      // An empty folder means "outside the folders"; undefined would be lost on the way.
      patch: 'groupFolder' in patch ? { ...patch, groupFolder: patch.groupFolder || '' } : patch,
      base: STATIC_PUBLIC_FINAL_REVIEW_VIDEOS.find((item) => item.id === videoId),
    });
  }

  public async createFolder(folderName: string): Promise<void> {
    await this.change('createFolder', { name: folderName });
  }

  public async renameFolder(oldName: string, newName: string): Promise<void> {
    await this.change('renameFolder', { from: oldName, to: newName, bases: STATIC_PUBLIC_FINAL_REVIEW_VIDEOS });
  }

  public async deleteFolder(folderName: string): Promise<void> {
    await this.change('deleteFolder', { name: folderName });
  }

  public async deleteVideoRecord(videoId: string): Promise<string | null> {
    return this.change('deleteVideo', { videoId });
  }
}

export const defaultFinalReviewVideosRepository = new ServerFinalReviewVideosRepository();
