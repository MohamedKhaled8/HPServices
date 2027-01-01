/** What the player remembers on this device only: how far each video was watched, the speed and the quality. */
import { useSyncExternalStore } from 'react';
import { PLAYBACK_SPEEDS } from '../domain/watching.ts';
import type { QualityChoice, WatchHistory } from '../domain/watching.ts';

const HISTORY_KEY = 'hp_video_watched_v1';
const SPEED_KEY = 'hp_video_speed_v1';
const QUALITY_KEY = 'hp_video_quality_v1';
const MAX_VIDEOS = 200;

function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or blocked: only the memory of it is lost
  }
}

let history: WatchHistory = read<WatchHistory>(HISTORY_KEY, {});
const listeners = new Set<() => void>();

export const getWatchHistory = (): WatchHistory => history;

export function rememberWatched(videoId: string, time: number, duration: number): void {
  if (!(duration > 0)) return;
  const entries = Object.entries({ ...history, [videoId]: { time, duration, at: Date.now() } });
  history = Object.fromEntries(entries.sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_VIDEOS));
  write(HISTORY_KEY, history);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useWatchHistory = (): WatchHistory => useSyncExternalStore(subscribe, getWatchHistory, getWatchHistory);

export function savedSpeed(): number {
  const speed = read(SPEED_KEY, 1);
  return PLAYBACK_SPEEDS.includes(speed) ? speed : 1;
}
export const rememberSpeed = (speed: number): void => write(SPEED_KEY, speed);

export function savedQuality(): QualityChoice {
  const choice = read<QualityChoice>(QUALITY_KEY, 'auto');
  return typeof choice === 'number' ? choice : 'auto';
}
export const rememberQuality = (choice: QualityChoice): void => write(QUALITY_KEY, choice);
