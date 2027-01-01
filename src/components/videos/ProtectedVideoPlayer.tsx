import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Maximize2, Minimize2, ShieldAlert } from 'lucide-react';
import {
  isFromBunny,
  isFromGoogle,
  isSecondServerAnswering,
  requestFinalReviewVideoPlayback,
  secondServerOf,
} from '../../modules/finalReviewVideos/infrastructure/videoAccessClient';
import { getStaticPublicDriveId } from '../../modules/finalReviewVideos/domain/staticPublicVideos';
import { formatTime, pickQuality, resumeTime } from '../../modules/finalReviewVideos/domain/watching';
import type { QualityChoice } from '../../modules/finalReviewVideos/domain/watching';
import type { VideoPlaybackAuthorization, VideoQuality } from '../../modules/finalReviewVideos/domain/types';
import {
  getWatchHistory,
  rememberQuality,
  rememberWatched,
  savedQuality,
  savedSpeed,
} from '../../modules/finalReviewVideos/infrastructure/watchStorage';
import { toErrorMessage } from '../../utils/errorMessage';
import { VideoControls } from './VideoControls';
import '../../styles/FinalReviewVideos.css';
import '../../styles/VideoPlayer.css';

const STREAM_FAILED = 'الفيديو مش راضي يفتح دلوقتي. اتأكد من الإنترنت واضغط «أعد المحاولة».';
const RETRY_WAITS_MS = [500, 2000, 5000];
const REMEMBER_EVERY_SECONDS = 5;

/** The shorter side, so a phone counts as a phone also when it is turned sideways. */
const screenSide = (): number => Math.min(window.screen.width, window.screen.height);

/** The browser's own name, as it reports it: "Google Chrome", "Opera"... Chrome-based browsers all look like Chrome in the user agent. */
function browserName(): string {
  const { brands } = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData ?? {};
  const own = brands?.map((b) => b.brand).find((b) => !/not.*brand|^chromium$/i.test(b));
  if (own) return own;
  return navigator.userAgent.match(/FBAN|FBAV|UCBrowser|PHX|MiuiBrowser|SamsungBrowser|OPR|Firefox|CriOS|; wv|Chrome|Safari/)?.[0].replace('; ', '') ?? 'other';
}

/** Shown small under the error, so one screenshot tells whether the site, the connection or the browser failed. */
async function failureCode(streamUrl: string | null, mediaError?: number): Promise<string> {
  const answer = streamUrl
    ? await fetch(streamUrl, { headers: { Range: 'bytes=0-1' }, signal: AbortSignal.timeout(8000) }).then((r) => r.status, () => 'net')
    : 'none';
  return `${mediaError ?? 0} / ${answer} / ${browserName()}`;
}

/**
 * Some phone browsers put their own player and download button over the video and then fail to play it.
 * On Android this link opens the same page in Chrome.
 */
function chromeLink(): string | null {
  if (!/Android/i.test(navigator.userAgent) || browserName() === 'Google Chrome') return null;
  const { host, pathname, search, protocol } = window.location;
  return `intent://${host}${pathname}${search}#Intent;scheme=${protocol.replace(':', '')};package=com.android.chrome;end`;
}

interface ProtectedVideoPlayerProps {
  videoId: string;
  title: string;
  fallbackWatermark?: string;
  /** Called when the video plays to its end. */
  onEnded?: () => void;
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
  onEnded,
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
  const recoveriesRef = useRef<number>(0);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const [attempt, setAttempt] = useState<number>(0);
  const [qualities, setQualities] = useState<VideoQuality[]>([]);
  const [qualityChoice, setQualityChoice] = useState<QualityChoice>(savedQuality);
  const [continuedFrom, setContinuedFrom] = useState<number>(0);
  const rememberedAtRef = useRef<number>(0);
  const [supportCode, setSupportCode] = useState<string>('');
  const waitTimerRef = useRef<number | undefined>(undefined);

  /** Takes the stream in the viewer's quality. After a try that failed, the main file is the safest. */
  const openStream = (res: VideoPlaybackAuthorization, mainFile = false) => {
    const available = res.qualities ?? [];
    setQualities(available);
    setStreamUrl((mainFile ? null : pickQuality(available, savedQuality(), screenSide())?.url) ?? res.streamUrl ?? null);
  };

  const chooseQuality = (choice: QualityChoice) => {
    rememberQuality(choice);
    setQualityChoice(choice);
    const url = pickQuality(qualities, choice, screenSide())?.url;
    const el = videoRef.current;
    if (!url || url === streamUrl || !el) return;
    resumeRef.current = { time: el.currentTime, play: !el.paused, speed: el.playbackRate };
    setStreamUrl(url);
  };

  const rememberTime = useCallback(() => {
    const el = videoRef.current;
    // While the file is being changed the time is 0 for a moment; that must not erase the real one.
    if (!el || resumeRef.current || el.readyState < 1) return;
    rememberedAtRef.current = el.currentTime;
    rememberWatched(videoId, el.currentTime, el.duration);
  }, [videoId]);

  // A chunk failed (expired ticket, weak connection): get a fresh stream ticket and continue from
  // the same second. A few tries close together, so a broken file still shows the error.
  const recoverStream = (): boolean => {
    const el = videoRef.current;
    if (!el) return false;
    if (Date.now() - lastRecoveryAtRef.current > 60_000) recoveriesRef.current = 0;
    if (recoveriesRef.current >= RETRY_WAITS_MS.length) return false;
    // The first new try may be only an ended ticket; after that the video comes from the site.
    const direct = !((isFromGoogle(streamUrl) || isFromBunny(streamUrl)) && recoveriesRef.current === 0);
    const mainFile = recoveriesRef.current > 0;
    const wait = RETRY_WAITS_MS[recoveriesRef.current++];
    lastRecoveryAtRef.current = Date.now();
    // A try that failed before the video opened must not lose the second the student had reached.
    resumeRef.current ??= { time: el.currentTime || 0, play: !el.paused, speed: el.playbackRate };
    window.clearTimeout(retryTimerRef.current);
    const timer = window.setTimeout(() => {
      requestFinalReviewVideoPlayback(videoId, undefined, direct)
        .then((res) => {
          if (retryTimerRef.current !== timer) return;
          if (res.authorized && res.streamUrl) {
            openStream(res, mainFile);
          } else {
            setError(toErrorMessage(res.reason, 'غير مصرح لك بتشغيل هذا الفيديو.'));
          }
        })
        .catch(() => {
          if (retryTimerRef.current === timer && !recoverStream()) setError(STREAM_FAILED);
        });
    }, wait);
    retryTimerRef.current = timer;
    return true;
  };

  const stopWaitWatch = () => {
    window.clearTimeout(waitTimerRef.current);
    waitTimerRef.current = undefined;
  };

  const bufferedSeconds = (): number => {
    const ranges = videoRef.current?.buffered;
    let total = 0;
    for (let i = 0; ranges && i < ranges.length; i++) total += ranges.end(i) - ranges.start(i);
    return total;
  };

  // A connection that hangs gives no error at all. Nothing new in 12 seconds: ask again from the same
  // second. A slow connection still brings something, so it is left alone.
  const watchForStall = () => {
    const before = bufferedSeconds();
    const timer = window.setTimeout(() => {
      const el = videoRef.current;
      if (waitTimerRef.current !== timer || !el || el.readyState < 1 || el.paused) return;
      if (bufferedSeconds() !== before) watchForStall();
      else if (navigator.onLine === false || !recoverStream()) watchForStall();
    }, 12_000);
    waitTimerRef.current = timer;
  };

  // When the second server goes away, the browser retries silently for over half a minute
  // before it reports an error. Ask the server after a few seconds and move to the site
  // if it is gone; if it answers, the wait is only a slow connection.
  const startWaitWatch = () => {
    stopWaitWatch();
    const server = secondServerOf(streamUrl);
    if (!server) return watchForStall();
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
    lastRecoveryAtRef.current = 0;
    recoveriesRef.current = 0;
    setSupportCode('');
    resumeRef.current = null;
    rememberedAtRef.current = 0;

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
        const from = resumeTime(getWatchHistory()[videoId]);
        resumeRef.current = { time: from, play: true, speed: savedSpeed() };
        setContinuedFrom(from);
        openStream(res);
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

    return () => {
      controller.abort();
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = undefined;
    };
  }, [videoId, attempt]);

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
      if (document.hidden) {
        videoRef.current?.pause();
        rememberTime();
      }
      setPrivacyBlur(document.hidden);
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [rememberTime]);

  useEffect(() => {
    if (!continuedFrom) return;
    const timer = window.setTimeout(() => setContinuedFrom(0), 8000);
    return () => window.clearTimeout(timer);
  }, [continuedFrom]);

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
      <div className="frv-player-shell vp-message">
        <Loader2 className="animate-spin" size={22} />
        <span>جاري تحميل الفيديو...</span>
      </div>
    );
  }

  if (error || (!streamUrl && !useDrivePreviewFallback)) {
    return (
      <div className="frv-player-shell" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#fca5a5', padding: '1rem', textAlign: 'center', gap: '8px' }}>
        <AlertCircle size={24} />
        <span style={{ fontSize: '0.85rem' }}>{toErrorMessage(error, 'تعذر تشغيل الفيديو.')}</span>
        <div className="frv-error-actions">
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>أعد المحاولة</button>
          {error === STREAM_FAILED && chromeLink() && <a href={chromeLink() || undefined}>افتح في كروم</a>}
        </div>
        {error === STREAM_FAILED && supportCode && (
          <small dir="ltr" style={{ color: '#94a3b8', fontSize: '0.7rem' }}>{supportCode}</small>
        )}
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
            resumeRef.current = null;
            if (!resume) return;
            if (resume.time > 0) e.currentTarget.currentTime = resume.time;
            e.currentTarget.playbackRate = resume.speed;
            // The viewer already pressed play to open the player. A phone that refuses gets the big button.
            if (resume.play) void e.currentTarget.play().catch(() => {});
          }}
          onTimeUpdate={(e) => {
            if (Math.abs(e.currentTarget.currentTime - rememberedAtRef.current) >= REMEMBER_EVERY_SECONDS) rememberTime();
          }}
          onPause={rememberTime}
          onEnded={onEnded}
          disableRemotePlayback
          disablePictureInPicture
          playsInline
          preload="metadata"
          aria-label={title}
          onContextMenu={(e) => e.preventDefault()}
          onDragStart={(e) => e.preventDefault()}
          onError={(e) => {
            if (staticPublicDriveId) {
              setUseDrivePreviewFallback(true);
            } else if (!recoverStream()) {
              setError(STREAM_FAILED);
              void failureCode(streamUrl, e.currentTarget.error?.code).then(setSupportCode);
            }
          }}
        />
      )}

      {useDrivePreviewFallback ? (
        <button
          type="button"
          className="frv-full-btn"
          onClick={() => void toggleFull()}
          aria-label={isFull ? 'تصغير الشاشة' : 'تكبير الشاشة'}
        >
          {isFull ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>
      ) : (
        <VideoControls
          videoRef={videoRef}
          title={title}
          isFull={isFull}
          onToggleFull={() => void toggleFull()}
          qualities={qualities}
          qualityChoice={qualityChoice}
          playingHeight={qualities.find((q) => q.url === streamUrl)?.height}
          onChooseQuality={chooseQuality}
        />
      )}

      {continuedFrom > 0 && !useDrivePreviewFallback && (
        <div className="vp-continued" role="status">
          <span>
            كملنا من <bdi dir="ltr">{formatTime(continuedFrom)}</bdi>
          </span>
          <button
            type="button"
            onClick={() => {
              if (videoRef.current) videoRef.current.currentTime = 0;
              setContinuedFrom(0);
            }}
          >
            ابدأ من الأول
          </button>
        </div>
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
