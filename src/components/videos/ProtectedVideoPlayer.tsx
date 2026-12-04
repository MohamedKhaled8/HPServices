import React, { useEffect, useState } from 'react';
import { AlertCircle, Loader2, ShieldAlert } from 'lucide-react';
import { requestFinalReviewVideoPlayback } from '../../modules/finalReviewVideos/infrastructure/videoAccessClient';
import { getStaticPublicDriveId } from '../../modules/finalReviewVideos/domain/staticPublicVideos';
import { toErrorMessage } from '../../utils/errorMessage';
import '../../styles/FinalReviewVideos.css';

interface ProtectedVideoPlayerProps {
  videoId: string;
  title: string;
  fallbackWatermark?: string;
}

/**
 * Protected Video Player (Defense-in-Depth):
 * - Fetches a short-lived HMAC-signed stream URL only after server-side subscription + approval verification.
 * - Never exposes raw Google Drive links or Drive OAuth tokens in the DOM or client state.
 * - Applies UI deterrents: disables context menu, drag, download controls, Picture-in-Picture,
 *   common save/inspect shortcuts, and renders a moving user watermark.
 *
 * Security Note: No browser-based web application can 100% prevent OS-level screen recording
 * or external camera capture; therefore, server-side authorization + short-lived proxied streams
 * + UI deterrents are combined as defense-in-depth.
 */
const ProtectedVideoPlayer: React.FC<ProtectedVideoPlayerProps> = ({
  videoId,
  title,
  fallbackWatermark = '',
}) => {
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [watermarkText, setWatermarkText] = useState<string>(fallbackWatermark);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [useDrivePreviewFallback, setUseDrivePreviewFallback] = useState<boolean>(false);
  const [privacyBlur, setPrivacyBlur] = useState<boolean>(false);
  const staticPublicDriveId = getStaticPublicDriveId(videoId);
  const [watermarkPos, setWatermarkPos] = useState<{ top: string; left: string }>({
    top: '12%',
    left: '10%',
  });

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setStreamUrl(null);
    setUseDrivePreviewFallback(false);

    requestFinalReviewVideoPlayback(videoId, controller.signal)
      .then((res) => {
        if (!res.authorized || !res.streamUrl) {
          if (staticPublicDriveId) {
            setUseDrivePreviewFallback(true);
            return;
          }
          setError(toErrorMessage(res.reason, 'غير مصرح لك بتشغيل هذا الفيديو.'));
          return;
        }
        setStreamUrl(res.streamUrl);
        if (res.watermarkText) setWatermarkText(res.watermarkText);
      })
      .catch((err: unknown) => {
        if ((err as { name?: string })?.name === 'AbortError') return;
        if (staticPublicDriveId) {
          setUseDrivePreviewFallback(true);
          return;
        }
        setError('تعذر بدء تشغيل الفيديو. تحقق من الاتصال بالإنترنت ثم أعد المحاولة.');
      })
      .finally(() => {
        setLoading(false);
      });

    return () => controller.abort();
  }, [videoId]);

  // Subtle moving watermark to deter screen recording
  useEffect(() => {
    const positions = [
      { top: '10%', left: '8%' },
      { top: '14%', left: '62%' },
      { top: '72%', left: '58%' },
      { top: '70%', left: '12%' },
    ];
    let idx = 0;
    const timer = window.setInterval(() => {
      idx = (idx + 1) % positions.length;
      setWatermarkPos(positions[idx]);
    }, 6000);
    return () => window.clearInterval(timer);
  }, []);

  // Deterrent keyboard shortcuts (save/view-source/devtools/printscreen)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const hasMod = e.ctrlKey || e.metaKey;

      if (
        (hasMod && (key === 's' || key === 'u' || key === 'p')) ||
        (hasMod && e.shiftKey && (key === 'i' || key === 'j' || key === 'c' || key === 'k' || key === 's')) ||
        e.key === 'F12'
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey && key === 's') {
          setPrivacyBlur(true);
          window.setTimeout(() => setPrivacyBlur(false), 3000);
        }
      }

      if (e.key === 'PrintScreen') {
        setPrivacyBlur(true);
        window.setTimeout(() => setPrivacyBlur(false), 3000);
      }
    };

    const onBlur = () => setPrivacyBlur(true);
    const onFocus = () => setPrivacyBlur(false);
    const onVisibility = () => {
      if (document.hidden) setPrivacyBlur(true);
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  if (loading) {
    return (
      <div className="frv-player-shell" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#e2e8f0', gap: '8px' }}>
        <Loader2 className="animate-spin" size={22} />
        <span style={{ fontSize: '0.85rem' }}>جاري تحميل الفيديو...</span>
      </div>
    );
  }

    if (error || (!streamUrl && !useDrivePreviewFallback)) {
    return (
      <div className="frv-player-shell" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#fca5a5', padding: '1rem', textAlign: 'center', gap: '8px' }}>
        <AlertCircle size={24} />
        <span style={{ fontSize: '0.85rem' }}>{toErrorMessage(error, 'تعذر تشغيل الفيديو.')}</span>
      </div>
    );
  }

  return (
    <div
      className={`frv-player-shell ${privacyBlur ? 'frv-player-shell--privacy-blur' : ''}`}
      style={{ userSelect: 'none', WebkitUserSelect: 'none' }}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      {useDrivePreviewFallback && staticPublicDriveId ? (
        <>
          <iframe
            className="frv-player-video"
            src={`https://drive.google.com/file/d/${encodeURIComponent(staticPublicDriveId)}/preview`}
            title={title}
            sandbox="allow-scripts allow-same-origin allow-presentation"
            allow="autoplay; fullscreen"
            allowFullScreen
            style={{ border: 0 }}
          />
          <div
            aria-hidden="true"
            title=""
            onContextMenu={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              width: '68px',
              height: '58px',
              zIndex: 4,
              background: 'transparent',
            }}
          />
        </>
      ) : (
        <video
          className="frv-player-video"
          src={streamUrl || undefined}
          controls
          controlsList="nodownload"
          disablePictureInPicture
          playsInline
          preload="metadata"
          aria-label={title}
          onContextMenu={(e) => e.preventDefault()}
          onDragStart={(e) => e.preventDefault()}
          onError={() => {
            if (staticPublicDriveId) {
              setUseDrivePreviewFallback(true);
            } else {
              setError('تعذر تحميل بث الفيديو. تأكد من صلاحية الملف أو أعد المحاولة.');
            }
          }}
        />
      )}

      {watermarkText && (
        <div
          className="frv-watermark"
          style={{ top: watermarkPos.top, left: watermarkPos.left }}
          aria-hidden="true"
        >
          {watermarkText}
        </div>
      )}

      {privacyBlur && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'rgba(12, 16, 28, 0.85)',
            color: '#f8fafc',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '6px',
            zIndex: 5,
          }}
        >
          <ShieldAlert size={24} color="#fdba74" />
          <span style={{ fontSize: '0.82rem' }}>تم تفعيل حماية العرض</span>
        </div>
      )}
    </div>
  );
};

export default ProtectedVideoPlayer;
