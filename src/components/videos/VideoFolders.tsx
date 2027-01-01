import React from 'react';
import { Play } from 'lucide-react';
import { formatLength, formatTime, isWatched, lastUnfinished, videosCount } from '../../modules/finalReviewVideos/domain/watching';
import type { WatchHistory } from '../../modules/finalReviewVideos/domain/watching';
import type { FinalReviewVideoCatalogItem } from '../../modules/finalReviewVideos/domain/types';
import { VideoCover } from './VideoCover';

export interface VideoFolder {
  name: string;
  items: FinalReviewVideoCatalogItem[];
}

interface VideoFoldersProps {
  folders: VideoFolder[];
  history: WatchHistory;
  canPlay: (video: FinalReviewVideoCatalogItem) => boolean;
  onOpen: (folder: string, videoId?: string) => void;
}

/** "3 فيديوهات · ساعتين و 5 دقايق". The total shows only when every length is known. */
function folderFacts(items: FinalReviewVideoCatalogItem[]): string {
  const total = items.every((v) => v.durationSeconds) ? items.reduce((sum, v) => sum + (v.durationSeconds ?? 0), 0) : 0;
  return [videosCount(items.length), total > 0 ? formatLength(total) : ''].filter(Boolean).join(' · ');
}

/** The first view: the video to continue, then the subjects. */
export const VideoFolders: React.FC<VideoFoldersProps> = ({ folders, history, canPlay, onOpen }) => {
  const playable = folders.flatMap(({ items }) => items).filter(canPlay);
  const nextId = lastUnfinished(history, playable.map((v) => v.id));
  const next = playable.find((v) => v.id === nextId);
  const nextFolder = folders.find(({ items }) => items.some((v) => v.id === nextId));

  return (
    <>
      {next && nextFolder && (
        <button type="button" className="vl-continue" onClick={() => onOpen(nextFolder.name, next.id)}>
          <VideoCover video={next} watched={history[next.id]} hideLength />
          <span className="vl-continue-text">
            <small>كمّل من حيث وقفت</small>
            <strong>{next.title}</strong>
            <span>
              وقفت عند <bdi dir="ltr">{formatTime(history[next.id].time)}</bdi>
            </span>
          </span>
          <span className="vl-continue-play" aria-hidden="true">
            <Play size={20} fill="currentColor" />
          </span>
        </button>
      )}

      <ul className="vl-folders">
        {folders.map(({ name, items }) => {
          const done = items.filter((v) => isWatched(history[v.id])).length;
          return (
            <li key={name}>
              <button type="button" className="vl-folder" onClick={() => onOpen(name)}>
                <VideoCover video={items.find((v) => v.thumbnailUrl) ?? items[0]} hideLength />
                <span className="vl-folder-text">
                  <strong>{name}</strong>
                  <span>{folderFacts(items)}</span>
                  {done > 0 && (
                    <span className="vl-folder-done">
                      <span className="vl-folder-line" aria-hidden="true">
                        <span style={{ width: `${(done / items.length) * 100}%` }} />
                      </span>
                      {done === items.length ? 'خلصتها كلها' : `شفت ${done} من ${items.length}`}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
};
