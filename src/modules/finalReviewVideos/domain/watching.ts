import type { VideoQuality } from './types.ts';

/** How far a viewer got in one video, in seconds. */
export interface WatchedPart {
  time: number;
  duration: number;
  /** When they last watched it, so the page can offer the latest one. */
  at: number;
}

export type WatchHistory = Record<string, WatchedPart>;

export type QualityChoice = 'auto' | number;

export const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

const FINISHED_SHARE = 0.95;
const WORTH_RESUMING_SECONDS = 15;
const PHONE_SIDE_PX = 500;

/** 0 to 1. */
export const watchedShare = (part?: WatchedPart): number =>
  part && part.duration > 0 ? Math.min(1, part.time / part.duration) : 0;

export const isWatched = (part?: WatchedPart): boolean => watchedShare(part) >= FINISHED_SHARE;

/** Where to continue, or 0 to start: a video that was just opened, or finished, starts from the beginning. */
export const resumeTime = (part?: WatchedPart): number =>
  part && part.time >= WORTH_RESUMING_SECONDS && !isWatched(part) ? part.time : 0;

/** "4:05", or "1:02:03" for an hour and more. */
export function formatTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

const counted = (n: number, one: string, two: string, few: string): string =>
  n === 0 ? '' : n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${one}`;

/** "ساعة و 20 دقيقة", for a folder's total. */
export function formatLength(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hoursText = counted(Math.floor(minutes / 60), 'ساعة', 'ساعتين', 'ساعات');
  const restText = counted(minutes % 60, 'دقيقة', 'دقيقتين', 'دقايق');
  return [hoursText, restText].filter(Boolean).join(' و ');
}

export const videosCount = (n: number): string => counted(n, 'فيديو', 'فيديوهين', 'فيديوهات');

/**
 * The quality to play. "Auto" gives a phone the smallest file, which looks the same on its screen and
 * costs the student and the site less data, and gives a bigger screen the clearest one.
 */
export function pickQuality(
  qualities: VideoQuality[],
  choice: QualityChoice,
  screenSide: number
): VideoQuality | null {
  if (qualities.length === 0) return null;
  const sorted = [...qualities].sort((a, b) => a.height - b.height);
  if (choice === 'auto') return screenSide <= PHONE_SIDE_PX ? sorted[0] : sorted[sorted.length - 1];
  return [...sorted].reverse().find((q) => q.height <= choice) ?? sorted[0];
}

/** The unfinished video watched last, or null. */
export function lastUnfinished(history: WatchHistory, ids: string[]): string | null {
  return (
    ids
      .filter((id) => resumeTime(history[id]) > 0)
      .sort((a, b) => history[b].at - history[a].at)[0] ?? null
  );
}
