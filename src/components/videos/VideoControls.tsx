import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronLeft, Loader2, Maximize, Minimize, Pause, Play, RotateCcw, RotateCw, Settings, Volume2, VolumeX } from 'lucide-react';
import { PLAYBACK_SPEEDS, formatTime } from '../../modules/finalReviewVideos/domain/watching';
import type { QualityChoice } from '../../modules/finalReviewVideos/domain/watching';
import type { VideoQuality } from '../../modules/finalReviewVideos/domain/types';
import { rememberSpeed, savedSpeed } from '../../modules/finalReviewVideos/infrastructure/watchStorage';

const SKIP_SECONDS = 10;
const HIDE_AFTER_MS = 3000;
const DOUBLE_TAP_MS = 300;

interface VideoControlsProps {
  videoRef: React.RefObject<HTMLVideoElement>;
  title: string;
  isFull: boolean;
  onToggleFull: () => void;
  qualities: VideoQuality[];
  qualityChoice: QualityChoice;
  playingHeight?: number;
  onChooseQuality: (choice: QualityChoice) => void;
}

interface PlaybackState {
  playing: boolean;
  waiting: boolean;
  time: number;
  duration: number;
  loadedUntil: number;
  muted: boolean;
}

const START: PlaybackState = { playing: false, waiting: true, time: 0, duration: 0, loadedUntil: 0, muted: false };

const speedLabel = (speed: number) => (speed === 1 ? 'عادية' : `${speed}x`);

/** What the video is doing right now, as the browser reports it. */
function usePlayback(videoRef: React.RefObject<HTMLVideoElement>): PlaybackState {
  const [state, setState] = useState(START);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const readPart = () => {
      let loadedUntil = 0;
      for (let i = 0; i < el.buffered.length; i++) {
        if (el.buffered.start(i) <= el.currentTime + 0.5) loadedUntil = Math.max(loadedUntil, el.buffered.end(i));
      }
      return { time: el.currentTime, loadedUntil, muted: el.muted || el.volume === 0, playing: !el.paused };
    };
    // Between two files of the same video the length is unknown for a moment: the old one stays on screen.
    const update = () =>
      setState((old) => (el.readyState < 1 ? { ...old, playing: !el.paused } : { ...old, ...readPart(), duration: el.duration || old.duration }));
    const wait = () => setState((old) => ({ ...old, waiting: true }));
    const go = () => setState((old) => ({ ...old, waiting: false }));
    const all: [string, () => void][] = [
      ...['play', 'pause', 'timeupdate', 'progress', 'durationchange', 'volumechange', 'seeking', 'ended'].map(
        (name): [string, () => void] => [name, update]
      ),
      ...['loadstart', 'waiting', 'seeking'].map((name): [string, () => void] => [name, wait]),
      ...['playing', 'canplay', 'seeked'].map((name): [string, () => void] => [name, go]),
    ];
    all.forEach(([name, run]) => el.addEventListener(name, run));
    update();
    if (el.readyState >= 3) go();
    return () => all.forEach(([name, run]) => el.removeEventListener(name, run));
  }, [videoRef]);

  return state;
}

export const VideoControls: React.FC<VideoControlsProps> = ({
  videoRef,
  title,
  isFull,
  onToggleFull,
  qualities,
  qualityChoice,
  playingHeight,
  onChooseQuality,
}) => {
  const { playing, waiting, time, duration, loadedUntil, muted } = usePlayback(videoRef);
  const [awake, setAwake] = useState(true);
  const [menu, setMenu] = useState<'closed' | 'main' | 'speed' | 'quality'>('closed');
  const [speed, setSpeed] = useState(savedSpeed);
  const [skipped, setSkipped] = useState<{ by: number; key: number } | null>(null);
  const [dragTime, setDragTime] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const sleepTimer = useRef<number>();
  const lastTap = useRef({ at: 0, timer: 0 });

  const wake = useCallback(() => {
    setAwake(true);
    window.clearTimeout(sleepTimer.current);
    sleepTimer.current = window.setTimeout(() => setAwake(false), HIDE_AFTER_MS);
  }, []);

  useEffect(() => {
    wake();
    return () => {
      window.clearTimeout(sleepTimer.current);
      window.clearTimeout(lastTap.current.timer);
    };
  }, [wake]);

  useEffect(() => {
    if (!skipped) return;
    const timer = window.setTimeout(() => setSkipped(null), 600);
    return () => window.clearTimeout(timer);
  }, [skipped]);

  const shown = awake || !playing || menu !== 'closed' || dragTime !== null;
  const shownTime = dragTime ?? time;

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  }, [videoRef]);

  const seekTo = useCallback(
    (to: number) => {
      const el = videoRef.current;
      if (el && el.duration > 0) el.currentTime = Math.min(Math.max(to, 0), el.duration);
    },
    [videoRef]
  );

  const skip = useCallback(
    (by: number) => {
      seekTo((videoRef.current?.currentTime ?? 0) + by);
      setSkipped({ by, key: Date.now() });
      wake();
    },
    [seekTo, videoRef, wake]
  );

  const toggleMute = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = !el.muted;
    if (!el.muted && el.volume === 0) el.volume = 1;
  }, [videoRef]);

  const changeSpeed = (next: number) => {
    if (videoRef.current) videoRef.current.playbackRate = next;
    setSpeed(next);
    rememberSpeed(next);
    setMenu('closed');
  };

  // The keys work while the viewer is on the player, or nowhere else on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inside = Boolean(rootRef.current?.parentElement?.contains(target));
      if ((!inside && target !== document.body) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') return setMenu('closed');
      // A focused button or slider already has its own use for these keys.
      const onControl = target?.closest('button, input');
      const run: Record<string, () => void> = {
        KeyF: onToggleFull,
        KeyM: toggleMute,
        KeyK: togglePlay,
        ...(onControl ? {} : { Space: togglePlay }),
        ...(target?.tagName === 'INPUT' ? {} : { ArrowRight: () => skip(SKIP_SECONDS), ArrowLeft: () => skip(-SKIP_SECONDS) }),
      };
      if (!run[e.code]) return;
      e.preventDefault();
      run[e.code]();
      wake();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onToggleFull, skip, toggleMute, togglePlay, wake]);

  // Mouse: a click plays or pauses. Finger: one tap shows or hides the buttons, two on a side skip 10 seconds.
  const onSurface = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (menu !== 'closed') return setMenu('closed');
    if (e.pointerType === 'mouse') return togglePlay();
    const box = e.currentTarget.getBoundingClientRect();
    const place = (e.clientX - box.left) / box.width;
    const isDouble = Date.now() - lastTap.current.at < DOUBLE_TAP_MS;
    window.clearTimeout(lastTap.current.timer);
    lastTap.current.at = isDouble ? 0 : Date.now();
    if (isDouble) {
      if (place > 0.6) skip(SKIP_SECONDS);
      else if (place < 0.4) skip(-SKIP_SECONDS);
      return;
    }
    const wasShown = shown;
    lastTap.current.timer = window.setTimeout(() => (wasShown && playing ? setAwake(false) : wake()), DOUBLE_TAP_MS);
  };

  const share = (seconds: number) => (duration > 0 ? `${Math.min(100, (seconds / duration) * 100)}%` : '0%');
  const qualityText =
    qualityChoice === 'auto' ? `تلقائي${playingHeight ? ` (${playingHeight}p)` : ''}` : `${playingHeight ?? qualityChoice}p`;
  const smallest = Math.min(...qualities.map((q) => q.height));

  const option = (key: React.Key, label: React.ReactNode, chosen: boolean, choose: () => void) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={chosen} className="vp-menu-item" onClick={choose}>
      <span className="vp-menu-check">{chosen && <Check size={16} />}</span>
      <span>{label}</span>
    </button>
  );

  return (
    <div
      ref={rootRef}
      className={`vp-layer ${shown ? '' : 'vp-layer--asleep'}`}
      dir="ltr"
      onPointerMove={(e) => e.pointerType === 'mouse' && wake()}
      onFocus={wake}
    >
      <div className="vp-surface" onPointerUp={onSurface} />

      {skipped && (
        <div key={skipped.key} className={`vp-skipped ${skipped.by > 0 ? 'vp-skipped--forward' : ''}`} aria-hidden="true">
          {skipped.by > 0 ? <RotateCw size={26} /> : <RotateCcw size={26} />}
          <span>{SKIP_SECONDS}</span>
        </div>
      )}

      <div className="vp-center">
        {waiting && (playing || duration === 0) ? (
          <span className="vp-loading" role="status" aria-label="جاري التحميل">
            <Loader2 className="animate-spin" size={40} />
          </span>
        ) : (
          <div className="vp-center-buttons">
            <button type="button" className="vp-btn vp-btn--skip" onClick={() => skip(-SKIP_SECONDS)} aria-label="ارجع 10 ثواني">
              <RotateCcw size={26} />
            </button>
            <button type="button" className="vp-btn vp-btn--play" onClick={togglePlay} aria-label={playing ? 'إيقاف مؤقت' : 'تشغيل'}>
              {playing ? <Pause size={30} fill="currentColor" /> : <Play size={30} fill="currentColor" />}
            </button>
            <button type="button" className="vp-btn vp-btn--skip" onClick={() => skip(SKIP_SECONDS)} aria-label="قدّم 10 ثواني">
              <RotateCw size={26} />
            </button>
          </div>
        )}
      </div>

      <div className="vp-bar">
        <div className="vp-seek">
          <div className="vp-seek-track">
            <span className="vp-seek-loaded" style={{ width: share(loadedUntil) }} />
            <span className="vp-seek-played" style={{ width: share(shownTime) }} />
          </div>
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={1}
            value={shownTime}
            aria-label={`مكان الوقوف في ${title}`}
            aria-valuetext={`${formatTime(shownTime)} من ${formatTime(duration)}`}
            onChange={(e) => {
              wake();
              setDragTime(Number(e.target.value));
            }}
            onPointerUp={() => {
              if (dragTime !== null) seekTo(dragTime);
              setDragTime(null);
            }}
            onKeyUp={() => {
              if (dragTime !== null) seekTo(dragTime);
              setDragTime(null);
            }}
            onPointerCancel={() => setDragTime(null)}
          />
        </div>

        <div className="vp-row">
          <button type="button" className="vp-btn" onClick={togglePlay} aria-label={playing ? 'إيقاف مؤقت' : 'تشغيل'}>
            {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </button>
          <button type="button" className="vp-btn" onClick={toggleMute} aria-label={muted ? 'تشغيل الصوت' : 'كتم الصوت'}>
            {muted ? <VolumeX size={20} /> : <Volume2 size={20} />}
          </button>
          <span className="vp-time">
            {formatTime(shownTime)} / {formatTime(duration)}
          </span>

          <span className="vp-gap" />

          <button
            type="button"
            className="vp-btn vp-btn--text"
            onClick={() => setMenu(menu === 'speed' ? 'closed' : 'speed')}
            aria-haspopup="menu"
            aria-expanded={menu === 'speed'}
            aria-label={`السرعة: ${speedLabel(speed)}`}
          >
            {speed}x
          </button>
          <button
            type="button"
            className="vp-btn"
            onClick={() => setMenu(menu === 'closed' ? 'main' : 'closed')}
            aria-haspopup="menu"
            aria-expanded={menu !== 'closed'}
            aria-label="الإعدادات"
          >
            <Settings size={20} />
          </button>
          <button type="button" className="vp-btn" onClick={onToggleFull} aria-label={isFull ? 'تصغير الشاشة' : 'تكبير الشاشة'}>
            {isFull ? <Minimize size={20} /> : <Maximize size={20} />}
          </button>
        </div>
      </div>

      {menu !== 'closed' && (
        <div className="vp-menu" dir="rtl" role="menu">
          {menu === 'main' ? (
            <>
              <button type="button" role="menuitem" className="vp-menu-item" onClick={() => setMenu('speed')}>
                <span>السرعة</span>
                <span className="vp-menu-value">
                  <bdi>{speedLabel(speed)}</bdi> <ChevronLeft size={16} />
                </span>
              </button>
              {qualities.length > 1 && (
                <button type="button" role="menuitem" className="vp-menu-item" onClick={() => setMenu('quality')}>
                  <span>الجودة</span>
                  <span className="vp-menu-value">
                    <bdi>{qualityText}</bdi> <ChevronLeft size={16} />
                  </span>
                </button>
              )}
            </>
          ) : (
            <>
              <button type="button" role="menuitem" className="vp-menu-item vp-menu-back" onClick={() => setMenu('main')}>
                <ArrowRight size={16} />
                <span>{menu === 'speed' ? 'السرعة' : 'الجودة'}</span>
              </button>
              {menu === 'speed'
                ? PLAYBACK_SPEEDS.map((value) => option(value, <bdi>{speedLabel(value)}</bdi>, value === speed, () => changeSpeed(value)))
                : [
                    option('auto', 'تلقائي', qualityChoice === 'auto', () => {
                      onChooseQuality('auto');
                      setMenu('closed');
                    }),
                    ...[...qualities]
                      .sort((a, b) => b.height - a.height)
                      .map(({ height }) =>
                        option(
                          height,
                          <>
                            <bdi>{height}p</bdi>
                            {height === smallest && <small> يوفّر النت</small>}
                          </>,
                          height === qualityChoice,
                          () => {
                            onChooseQuality(height);
                            setMenu('closed');
                          }
                        )
                      ),
                  ]}
            </>
          )}
        </div>
      )}
    </div>
  );
};
