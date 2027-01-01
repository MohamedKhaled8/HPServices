import React, { Suspense, useEffect, useRef } from 'react';
import { Lock, Play, Loader2, Globe } from 'lucide-react';
import type { FinalReviewVideoCatalogItem } from '../../modules/finalReviewVideos/domain/types';

const ProtectedVideoPlayer = React.lazy(() => import('./ProtectedVideoPlayer'));

interface FinalReviewVideoCardProps {
  video: FinalReviewVideoCatalogItem;
  isUnlocked: boolean;
  isChecking: boolean;
  isPlaying: boolean;
  lockedMessage: string;
  studentWatermark: string;
  onPlay: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export const FinalReviewVideoCard: React.FC<FinalReviewVideoCardProps> = ({
  video,
  isUnlocked,
  isChecking,
  isPlaying,
  lockedMessage,
  studentWatermark,
  onPlay,
}) => {
  const cardRef = useRef<HTMLElement>(null);
  // The open card grows to a full row, often below the screen.
  useEffect(() => {
    if (isPlaying) cardRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [isPlaying]);

  return (
    <article ref={cardRef} style={{ scrollMarginTop: '16px' }} className={`frv-video-card ${isPlaying ? 'frv-video-card--active' : ''}`}>
      <div className="frv-video-stage">
        {isPlaying ? (
          <Suspense
            fallback={
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#e2e8f0' }}>
                <Loader2 className="animate-spin" size={20} />
                <span style={{ fontSize: '0.82rem' }}>جاري تجهيز المشغل...</span>
              </div>
            }
          >
            <ProtectedVideoPlayer
              videoId={video.id}
              title={video.title}
              fallbackWatermark={studentWatermark}
            />
          </Suspense>
        ) : (
          <>
            <div className="frv-video-preview-bg" />
            {isUnlocked ? (
              <button
                type="button"
                className="frv-btn frv-btn--primary"
                style={{ position: 'relative', zIndex: 2, borderRadius: '999px', padding: '0.7rem 1.35rem' }}
                onClick={onPlay}
              >
                <Play size={18} />
                تشغيل الفيديو
              </button>
            ) : (
              <div className="frv-blur-gate" role="status" aria-live="polite">
                <div className="frv-blur-gate-icon">
                  {isChecking ? <Loader2 className="animate-spin" size={20} /> : <Lock size={20} />}
                </div>
                <p className="frv-blur-gate-text">{isChecking ? 'بنتأكد من اشتراكك...' : lockedMessage}</p>
              </div>
            )}
          </>
        )}
      </div>

      <div className="frv-video-body">
        <h3 className="frv-video-title">{video.title}</h3>
        {video.description && <p className="frv-video-desc">{video.description}</p>}
        <div className="frv-video-meta">
          <span>المراجعة النهائية</span>
          {video.isPublic && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                color: '#047857',
                background: '#d1fae5',
                padding: '2px 8px',
                borderRadius: '999px',
                fontWeight: 600,
                fontSize: '0.75rem',
              }}
            >
              <Globe size={12} />
              متاح للجميع
            </span>
          )}
          {video.fileSizeBytes > 0 && <span>• {formatBytes(video.fileSizeBytes)}</span>}
        </div>
      </div>
    </article>
  );
};
