import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Loader2, Lock, Play, SkipForward } from 'lucide-react';
import { formatTime, isWatched, lastUnfinished, resumeTime } from '../../modules/finalReviewVideos/domain/watching';
import type { WatchHistory } from '../../modules/finalReviewVideos/domain/watching';
import type { FinalReviewVideoCatalogItem } from '../../modules/finalReviewVideos/domain/types';
import { VideoCover } from './VideoCover';

const ProtectedVideoPlayer = React.lazy(() => import('./ProtectedVideoPlayer'));

interface VideoWatchProps {
  videos: FinalReviewVideoCatalogItem[];
  history: WatchHistory;
  /** Opens this one and plays it at once. */
  startWith?: string;
  canPlay: (video: FinalReviewVideoCatalogItem) => boolean;
  isChecking: boolean;
  lockedMessage: string;
  studentWatermark: string;
}

/** One subject: the player, and beside it the list of its videos. */
export const VideoWatch: React.FC<VideoWatchProps> = ({
  videos,
  history,
  startWith,
  canPlay,
  isChecking,
  lockedMessage,
  studentWatermark,
}) => {
  const [chosenId, setChosenId] = useState<string>(
    () =>
      startWith ??
      lastUnfinished(history, videos.map((v) => v.id)) ??
      (videos.find((v) => canPlay(v) && !isWatched(history[v.id])) ?? videos[0]).id
  );
  const [isPlaying, setIsPlaying] = useState(Boolean(startWith));
  const [hasEnded, setHasEnded] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);

  const index = Math.max(0, videos.findIndex((v) => v.id === chosenId));
  const video = videos[index];
  const next = videos.slice(index + 1).find(canPlay);
  const isOpen = canPlay(video);

  const choose = (id: string) => {
    setChosenId(id);
    setHasEnded(false);
    setIsPlaying(true);
  };

  // On a phone the list is under the player, so the chosen video may be above the screen.
  useEffect(() => {
    const box = stageRef.current?.getBoundingClientRect();
    if (isPlaying && box && (box.top < 0 || box.bottom > window.innerHeight)) {
      stageRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, [isPlaying, chosenId]);

  return (
    <div className="vl-watch">
      <div className="vl-main">
        <div ref={stageRef} className="vl-stage">
          {isOpen && isPlaying ? (
            <Suspense
              fallback={
                <span className="vl-stage-note">
                  <Loader2 className="animate-spin" size={22} /> جاري تجهيز المشغل...
                </span>
              }
            >
              <ProtectedVideoPlayer
                key={video.id}
                videoId={video.id}
                title={video.title}
                fallbackWatermark={studentWatermark}
                onEnded={() => setHasEnded(true)}
              />
            </Suspense>
          ) : isOpen ? (
            <button type="button" className="vl-poster" onClick={() => setIsPlaying(true)} aria-label={`تشغيل ${video.title}`}>
              <VideoCover video={video} watched={history[video.id]}>
                <span className="vl-poster-play">
                  <Play size={32} fill="currentColor" />
                </span>
              </VideoCover>
            </button>
          ) : (
            <span className="vl-stage-note" role="status">
              {isChecking ? <Loader2 className="animate-spin" size={22} /> : <Lock size={22} />}
              {isChecking ? 'بنتأكد من اشتراكك...' : lockedMessage}
            </span>
          )}
        </div>

        <div className="vl-about">
          <div>
            <h3>{video.title}</h3>
            {video.description && <p>{video.description}</p>}
          </div>
          {next && (
            <button type="button" className={`vl-next ${hasEnded ? 'vl-next--now' : ''}`} onClick={() => choose(next.id)}>
              <SkipForward size={17} className="vl-flip" /> الفيديو اللي بعده
            </button>
          )}
        </div>
      </div>

      <ol className="vl-list" aria-label="فيديوهات المادة">
        {videos.map((item, i) => {
          const from = resumeTime(history[item.id]);
          const open = canPlay(item);
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`vl-item ${item.id === video.id ? 'vl-item--current' : ''}`}
                aria-current={item.id === video.id || undefined}
                onClick={() => choose(item.id)}
              >
                <VideoCover video={item} watched={history[item.id]}>
                  {!open && (
                    <span className="vl-item-lock">
                      {isChecking ? <Loader2 className="animate-spin" size={18} /> : <Lock size={18} aria-label="مقفول" />}
                    </span>
                  )}
                </VideoCover>
                <span className="vl-item-text">
                  <strong>{item.title}</strong>
                  <span>
                    {item.id === video.id && isPlaying && open ? (
                      'شغّال دلوقتي'
                    ) : from > 0 ? (
                      <>
                        وقفت عند <bdi dir="ltr">{formatTime(from)}</bdi>
                      </>
                    ) : item.isPublic ? (
                      'متاح للجميع'
                    ) : (
                      `فيديو ${i + 1}`
                    )}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
