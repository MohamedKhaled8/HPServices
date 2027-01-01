import React, { useState } from 'react';
import { Check, Film } from 'lucide-react';
import { formatTime, isWatched, watchedShare } from '../../modules/finalReviewVideos/domain/watching';
import type { WatchedPart } from '../../modules/finalReviewVideos/domain/watching';
import type { FinalReviewVideoCatalogItem } from '../../modules/finalReviewVideos/domain/types';

interface VideoCoverProps {
  video: FinalReviewVideoCatalogItem;
  watched?: WatchedPart;
  /** Drawn over the picture: a play button, a lock... */
  children?: React.ReactNode;
  hideLength?: boolean;
}

/** A picture from the video with its length and how much of it was watched. */
export const VideoCover: React.FC<VideoCoverProps> = ({ video, watched, children, hideLength }) => {
  // The address is what failed, so a newer one is tried again.
  const [failedUrl, setFailedUrl] = useState('');
  const { thumbnailUrl, durationSeconds } = video;
  const share = watchedShare(watched);

  return (
    <span className="vl-cover">
      {thumbnailUrl && thumbnailUrl !== failedUrl ? (
        <img src={thumbnailUrl} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailedUrl(thumbnailUrl)} />
      ) : (
        <span className="vl-cover-empty">
          <Film size={28} aria-hidden="true" />
        </span>
      )}
      {children}
      {!hideLength && isWatched(watched) ? (
        <span className="vl-chip vl-chip--done">
          <Check size={13} /> اتشاف
        </span>
      ) : (
        !hideLength && durationSeconds ? <span className="vl-chip" dir="ltr">{formatTime(durationSeconds)}</span> : null
      )}
      {share > 0 && (
        <span className="vl-cover-progress" aria-hidden="true">
          <span style={{ width: `${share * 100}%` }} />
        </span>
      )}
    </span>
  );
};
