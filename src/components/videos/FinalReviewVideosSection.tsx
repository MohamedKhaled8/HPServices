import React, { Suspense, useState } from 'react';
import { Lock, Play, Video, Loader2, CheckCircle2 } from 'lucide-react';
import { useFinalReviewVideos } from '../../modules/finalReviewVideos/application/useFinalReviewVideos';
import { FINAL_REVIEW_SERVICE_ID } from '../../modules/finalReviewVideos/domain/constants';
import '../../styles/FinalReviewVideos.css';

// Lazy-load heavy player ONLY when access is verified and user clicks Play
const ProtectedVideoPlayer = React.lazy(() => import('./ProtectedVideoPlayer'));

interface FinalReviewVideosSectionProps {
  serviceId: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

const FinalReviewVideosSection: React.FC<FinalReviewVideosSectionProps> = ({ serviceId }) => {
  // Strict domain boundary: never render outside Final Review (`serviceId === '8'`)
  if (String(serviceId) !== FINAL_REVIEW_SERVICE_ID) {
    return null;
  }

  const { videos, isLoading, loadError, access, lockedMessage, studentWatermark } =
    useFinalReviewVideos({ serviceId: FINAL_REVIEW_SERVICE_ID });

  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);

  if (isLoading) {
    return (
      <section className="form-section frv-container" aria-label="فيديوهات المراجعة النهائية">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#475569' }}>
          <Loader2 className="animate-spin" size={18} />
          <span>جاري تحميل فيديوهات المراجعة النهائية...</span>
        </div>
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="form-section frv-container">
        <div style={{ color: '#b91c1c', fontSize: '0.9rem' }}>{loadError}</div>
      </section>
    );
  }

  if (videos.length === 0) {
    return null;
  }

  return (
    <section
      className="form-section frv-container"
      aria-label="فيديوهات المراجعة النهائية"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
        <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Video size={20} color="#f97316" />
          فيديوهات المراجعة النهائية
        </h2>
        {access.isUnlocked ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.8rem', fontWeight: 600, color: '#047857', background: '#d1fae5', padding: '4px 10px', borderRadius: '999px' }}>
            <CheckCircle2 size={14} />
            مفعل لحسابك
          </span>
        ) : (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.8rem', fontWeight: 600, color: '#9a3412', background: '#ffedd5', padding: '4px 10px', borderRadius: '999px' }}>
            <Lock size={14} />
            للمشتركين الموافق عليهم فقط
          </span>
        )}
      </div>

      <div className={`frv-videos-grid ${videos.length === 1 ? 'frv-videos-grid--single' : ''}`}>
        {videos.map((video) => {
          const isPlayingThis = access.isUnlocked && activeVideoId === video.id;

          return (
            <article
              key={video.id}
              className={`frv-video-card ${isPlayingThis ? 'frv-video-card--active' : ''}`}
            >
              <div className="frv-video-stage">
                {isPlayingThis ? (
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
                    {access.isUnlocked ? (
                      <button
                        type="button"
                        className="frv-btn frv-btn--primary"
                        style={{ position: 'relative', zIndex: 2, borderRadius: '999px', padding: '0.7rem 1.35rem' }}
                        onClick={() => setActiveVideoId(video.id)}
                      >
                        <Play size={18} />
                        تشغيل الفيديو
                      </button>
                    ) : (
                      <div className="frv-blur-gate" role="status" aria-live="polite">
                        <div className="frv-blur-gate-icon">
                          <Lock size={20} />
                        </div>
                        <p className="frv-blur-gate-text">{lockedMessage}</p>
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
                  {video.fileSizeBytes > 0 && <span>• {formatBytes(video.fileSizeBytes)}</span>}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
};

export default FinalReviewVideosSection;
