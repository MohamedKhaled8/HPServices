import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Maximize2, Minimize2, ShieldAlert } from 'lucide-react';
import {
  isSecondServerAnswering,
  requestFinalReviewVideoPlayback,
  secondServerOf,
} from '../../modules/finalReviewVideos/infrastructure/videoAccessClient';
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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  // Full screen is the whole box and not the video alone, so the student's name stays on top of it.
  const [nativeFull, setNativeFull] = useState<boolean>(false);
  const [coverFull, setCoverFull] = useState<boolean>(false);
  const isFull = nativeFull || coverFull;
  const resumeRef = useRef<{ time: number; play: boolean; speed: number } | null>(null);
  const lastRecoveryAtRef = useRef<number>(0);
  const waitTimerRef = useRef<number | undefined>(undefined);

  // A chunk failed mid-watch (expired ticket, dropped connection): get a fresh stream
  // ticket and continue from the same second. At most once a minute, so a broken file
  // still shows the error instead of retrying forever.
  const recoverStream = (): boolean => {
    const el = videoRef.current;
    if (!el || Date.now() - lastRecoveryAtRef.current < 60_000) return false;
    lastRecoveryAtRef.current = Date.now();
    resumeRef.current = { time: el.currentTime || 0, play: !el.paused, speed: el.playbackRate };
    requestFinalReviewVideoPlayback(videoId, undefined, true)
      .then((res) => {
        if (res.authorized && res.streamUrl) {
          setStreamUrl(res.streamUrl);
        } else {
          setError(toErrorMessage(res.reason, 'غير مصرح لك بتشغيل هذا الفيديو.'));
        }
      })
      .catch(() => setError('تعذر تحميل بث الفيديو. تأكد من صلاحية الملف أو أعد المحاولة.'));
    return true;
  };

  const stopWaitWatch = () => {
    window.clearTimeout(waitTimerRef.current);
    waitTimerRef.current = undefined;
  };

  // When the second server goes away, the browser retries silently for over half a minute
  // before it reports an error. Ask the server after a few seconds and move to the site
  // if it is gone; if it answers, the wait is only a slow connection.
  const startWaitWatch = () => {
    stopWaitWatch();
    const server = secondServerOf(streamUrl);
    if (!server) return;
    const timer = window.setTimeout(async () => {
      const answering = await isSecondServerAnswering(server);
      if (waitTimerRef.current !== timer) return;
      if (answering) startWaitWatch();
      else recoverStream();
    }, 4000);
    waitTimerRef.current = timer;
  };

  useEffect(() => () => {
    window.clearTimeout(waitTimerRef.current);
    waitTimerRef.current = undefined;
  }, [streamUrl]);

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
    resumeRef.current = null;
    lastRecoveryAtRef.current = 0;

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
        if (res.watermarkText && res.watermarkText !== 'public') setWatermarkText(res.watermarkText);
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
      { top: '14%', left: '40%' },
      { top: '72%', left: '36%' },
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

    const onVisibility = () => {
      if (document.hidden) videoRef.current?.pause();
      setPrivacyBlur(document.hidden);
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    const onChange = () => setNativeFull(document.fullscreenElement === shellRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFull = async () => {
    if (coverFull) return setCoverFull(false);
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    const shell = shellRef.current;
    if (!shell?.requestFullscreen) return setCoverFull(true); // iPhone
    try {
      await shell.requestFullscreen();
      // Turn the phone's screen sideways, as the video's own button did. Not every browser allows it.
      const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      await orientation?.lock?.('landscape').catch(() => {});
    } catch {
      setCoverFull(true);
    }
  };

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
      ref={shellRef}
      className={`frv-player-shell ${privacyBlur ? 'frv-player-shell--privacy-blur' : ''} ${coverFull ? 'frv-player-shell--cover' : ''}`}
      style={{ userSelect: 'none', WebkitUserSelect: 'none' }}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      {useDrivePreviewFallback && staticPublicDriveId ? (
        <>
          <div className="frv-drive-frame">
            <iframe
              className="frv-player-video"
              src={`https://drive.google.com/file/d/${encodeURIComponent(staticPublicDriveId)}/preview`}
              title={title}
              sandbox="allow-scripts allow-same-origin allow-presentation"
              allow="autoplay"
            />
          </div>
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
              top: '6px',
              right: '6px',
              width: '44px',
              height: '40px',
              zIndex: 4,
              background: '#0f172a',
              borderRadius: '8px',
            }}
          />
        </>
      ) : (
        <video
          ref={videoRef}
          className="frv-player-video"
          src={streamUrl || undefined}
          onLoadStart={startWaitWatch}
          onWaiting={startWaitWatch}
          onPlaying={stopWaitWatch}
          onLoadedMetadata={(e) => {
            stopWaitWatch();
            const resume = resumeRef.current;
            if (!resume) return;
            resumeRef.current = null;
            e.currentTarget.currentTime = resume.time;
            e.currentTarget.playbackRate = resume.speed;
            if (resume.play) void e.currentTarget.play().catch(() => {});
          }}
          controls
          controlsList="nodownload nofullscreen noremoteplayback"
          disablePictureInPicture
          playsInline
          preload="metadata"
          aria-label={title}
          onContextMenu={(e) => e.preventDefault()}
          onDragStart={(e) => e.preventDefault()}
          onError={() => {
            if (staticPublicDriveId) {
              setUseDrivePreviewFallback(true);
            } else if (!recoverStream()) {
              setError('تعذر تحميل بث الفيديو. تأكد من صلاحية الملف أو أعد المحاولة.');
            }
          }}
        />
      )}

      <button
        type="button"
        className="frv-full-btn"
        onClick={() => void toggleFull()}
        aria-label={isFull ? 'تصغير الشاشة' : 'تكبير الشاشة'}
      >
        {isFull ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
      </button>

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
