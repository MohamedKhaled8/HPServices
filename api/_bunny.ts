/**
 * The subscriber videos on Bunny Stream, converted there to a format every phone plays. New videos are
 * uploaded straight to it. Older ones also have an original on Google Drive: when Bunny does not answer
 * (the credit ended, for example), those play the older ways.
 */
import crypto from 'crypto';
import { videoPermission } from './_googleVideo.js';
import { editVideoLibrary } from './_videoLibrary.js';
import type { VideoItem, VideoLibrary, VideoSource } from './_videoLibraryTypes.js';

const LIBRARY_ID = process.env.BUNNY_LIBRARY_ID || '859285';
const CDN_HOST = process.env.BUNNY_CDN_HOST || 'vz-068a7bed-207.b-cdn.net';
const API_KEY = (process.env.BUNNY_API_KEY ?? '').trim();
const TOKEN_KEY = (process.env.BUNNY_TOKEN_KEY ?? '').trim();
const API = `https://video.bunnycdn.com/library/${LIBRARY_ID}/videos`;
const SITE_URL = 'https://hpservice.vercel.app/';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CHECK_EVERY_MS = 20_000;
const ANSWER_FRESH_MS = 60_000;
const FINISHED = 4;
const FAILED = [5, 6];
const GUID_RE = /^[0-9a-f-]{36}$/i;

interface BunnyVideo {
  guid: string;
  title?: string;
  status?: number;
  hasMP4Fallback?: boolean;
  availableResolutions?: string | null;
  /** Seconds. */
  length?: number;
}

/** Until the owner turns it on for students, only admins get the videos from Bunny. */
export const isBunnyFor = (isAdmin: boolean): boolean =>
  Boolean(TOKEN_KEY && CDN_HOST) && (isAdmin || process.env.BUNNY_FOR_STUDENTS === 'on');

/** A Bunny address that opens this one file and stops working at `expires` (seconds). */
export function signBunnyUrl(host: string, path: string, expires: number, key: string): string {
  const hash = crypto.createHmac('sha256', key).update(`${path}${expires}`).digest('base64url');
  return `https://${host}${path}?token=HS256-${hash}&expires=${expires}`;
}

/** The qualities of a finished video that have a plain file, smallest first. Empty while there is none. */
export function readyHeights(video: BunnyVideo): number[] {
  if (video.status !== FINISHED || !video.hasMP4Fallback) return [];
  const heights = (video.availableResolutions ?? '').split(',').map((r) => parseInt(r, 10)).filter((h) => h > 0);
  return heights.sort((a, b) => a - b);
}

const fileOf = (height: number): string => `play_${height}p.mp4`;

const answers = new Map<string, { ok: boolean; until: number }>();

async function isAnswering(path: string, url: string): Promise<boolean> {
  const known = answers.get(path);
  if (known && Date.now() < known.until) return known.ok;
  const ok = await fetch(url, {
    headers: { Range: 'bytes=0-1', Referer: SITE_URL },
    signal: AbortSignal.timeout(2500),
  }).then(
    async (r) => {
      await r.body?.cancel();
      return r.status === 206;
    },
    () => false
  );
  if (!ok) console.warn('[bunny] no answer for', path);
  answers.set(path, { ok, until: Date.now() + ANSWER_FRESH_MS });
  return ok;
}

export interface BunnyStream {
  streamUrl: string;
  /** Every quality the viewer can choose, smallest first. */
  qualities: { height: number; url: string }[];
}

/** Where the player takes this video from Bunny, or null when it must use the older ways. */
export async function bunnyStream(source: VideoSource, usableUntil: number): Promise<BunnyStream | null> {
  const { bunnyId, bunnyFile, bunnyHeights } = source;
  if (!TOKEN_KEY || !CDN_HOST || typeof bunnyId !== 'string' || typeof bunnyFile !== 'string') return null;
  // The same address for an hour, so watching again can use what the browser kept.
  const expires = (Math.ceil(usableUntil / HOUR_MS) * HOUR_MS) / 1000;
  const urlOf = (file: string) => signBunnyUrl(CDN_HOST, `/${bunnyId}/${file}`, expires, TOKEN_KEY);
  const streamUrl = urlOf(bunnyFile);
  if (!(await isAnswering(`/${bunnyId}/${bunnyFile}`, streamUrl))) return null;
  const heights = Array.isArray(bunnyHeights) ? bunnyHeights.map(Number).filter((h) => h > 0) : [];
  return { streamUrl, qualities: heights.map((height) => ({ height, url: urlOf(fileOf(height)) })) };
}

/** Adds each video's picture and length, as Bunny knows them. The picture's address ends within two days. */
export function withBunnyDetails<T extends { items: VideoItem[] }>(view: T, { sources }: VideoLibrary): T {
  const expires = (Math.ceil(Date.now() / DAY_MS) + 1) * (DAY_MS / 1000);
  return {
    ...view,
    items: view.items.map((item) => {
      const { bunnyId, bunnyFile, bunnySeconds } = sources[item.id] ?? {};
      return {
        ...item,
        ...(Number(bunnySeconds) > 0 ? { durationSeconds: Number(bunnySeconds) } : {}),
        ...(TOKEN_KEY && typeof bunnyId === 'string' && bunnyFile
          ? { thumbnailUrl: signBunnyUrl(CDN_HOST, `/${bunnyId}/thumbnail.jpg`, expires, TOKEN_KEY) }
          : {}),
      };
    }),
  };
}

async function askBunny<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { AccessKey: API_KEY, Accept: 'application/json', 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Bunny answered ${res.status}`);
  return (await res.json()) as T;
}

async function findCopy(videoId: string, source: VideoSource): Promise<BunnyVideo | null> {
  if (typeof source.bunnyId === 'string') return askBunny<BunnyVideo>(`/${source.bunnyId}`);
  const { items } = await askBunny<{ items?: BunnyVideo[] }>(`?search=${encodeURIComponent(videoId)}`);
  return items?.find((v) => GUID_RE.test(v.guid) && v.title?.includes(videoId)) ?? null;
}

/** Remembers something about a video's copy, unless its file was changed or removed meanwhile. */
const remember = (videoId: string, driveFileId: string | undefined, facts: Record<string, unknown>) =>
  editVideoLibrary((library) => {
    const source = library.sources[videoId];
    if (source?.driveFileId !== driveFileId) return library;
    return { ...library, sources: { ...library.sources, [videoId]: { ...source, ...facts } } };
  });

const mayAskAgain = (source: VideoSource, now: number): boolean => now - Number(source.bunnyAskedAt || 0) > HOUR_MS;

/** Written before sending, so two visitors at the same moment do not send the same video twice. */
async function claim(videoId: string, driveFileId: string): Promise<boolean> {
  const at = Date.now();
  const { before, after } = await editVideoLibrary((library) => {
    const source = library.sources[videoId];
    if (source?.driveFileId !== driveFileId || !mayAskAgain(source, at)) return library;
    return { ...library, sources: { ...library.sources, [videoId]: { ...source, bunnyAskedAt: at } } };
  });
  return before !== after;
}

async function moveOn(library: VideoLibrary, videoId: string, prepare: (driveFileId: string) => Promise<unknown>): Promise<void> {
  const source = library.sources[videoId];
  const { driveFileId } = source;
  const copy = await findCopy(videoId, source);
  if (copy) {
    const heights = readyHeights(copy);
    if (FAILED.includes(copy.status ?? 0) && !driveFileId) {
      await remember(videoId, driveFileId, { bunnyFailed: true });
      return;
    }
    if (heights.length > 0 || copy.guid !== source.bunnyId) {
      await remember(videoId, driveFileId, {
        bunnyId: copy.guid,
        ...(heights.length > 0
          ? { bunnyFile: fileOf(heights[heights.length - 1]), bunnyHeights: heights, bunnySeconds: copy.length ?? 0 }
          : {}),
      });
    }
    return;
  }
  if (!driveFileId || !mayAskAgain(source, Date.now())) return;
  await prepare(driveFileId);
  if (!(await claim(videoId, driveFileId))) return;
  const title = library.items.find((item) => item.id === videoId)?.title ?? '';
  await askBunny('/fetch', {
    method: 'POST',
    body: JSON.stringify({
      url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
      // Read-only, ends within the hour, and opens only the subscriber videos.
      headers: { Authorization: `Bearer ${(await videoPermission()).token}` },
      title: `${title} [${videoId}]`,
    }),
  });
}

/** Keeps the server awake for this work after it answered; the same switch `@vercel/functions` uses. */
function afterAnswer(work: Promise<void>): void {
  const host = (globalThis as Record<symbol, unknown>)[Symbol.for('@vercel/request-context')] as
    | { get?: () => { waitUntil?: (work: Promise<unknown>) => void } | undefined }
    | undefined;
  host?.get?.()?.waitUntil?.(work);
}

let lastSyncAt = 0;

/**
 * One step for one video that has no ready copy yet: send it to Bunny, or see whether it is ready.
 * Runs after the answer was sent, so nobody waits for it, and never fails. `prepare` lets the site's account read the file.
 */
export function syncBunny(
  library: VideoLibrary,
  prepare: (driveFileId: string) => Promise<unknown>,
  only?: string
): void {
  if (!API_KEY || (!only && Date.now() - lastSyncAt < CHECK_EVERY_MS)) return;
  const incomplete = Object.keys(library.sources).filter(
    (id) => !library.sources[id].bunnyHeights && !library.sources[id].bunnyFailed && (!only || id === only) && library.items.some((item) => item.id === id)
  );
  // A video nobody can watch yet goes before one whose details only are missing.
  const unplayable = incomplete.filter((id) => !library.sources[id].bunnyFile);
  const waiting = unplayable.length > 0 ? unplayable : incomplete;
  if (waiting.length === 0) return;
  lastSyncAt = Date.now();
  // A different one each time, so a video that cannot be converted does not hold the others.
  const videoId = waiting[Math.floor(Math.random() * waiting.length)];
  afterAnswer(
    moveOn(library, videoId, prepare).catch((err) =>
      console.warn('[bunny]', videoId, err instanceof Error ? err.message : String(err))
    )
  );
}

export interface BunnyUploadTicket {
  bunnyId: string;
  libraryId: string;
  expires: number;
  signature: string;
}

/** Lets an admin's browser send one file straight to Bunny, for a day. The key itself never leaves the server. */
export async function createBunnyUpload(videoId: string, title: string): Promise<BunnyUploadTicket> {
  if (!API_KEY) throw new Error('Bunny is not set up');
  const { guid } = await askBunny<BunnyVideo>('', {
    method: 'POST',
    body: JSON.stringify({ title: `${title} [${videoId}]` }),
  });
  const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
  const signature = crypto.createHash('sha256').update(`${LIBRARY_ID}${API_KEY}${expires}${guid}`).digest('hex');
  return { bunnyId: guid, libraryId: LIBRARY_ID, expires, signature };
}

/** After a video is deleted from the dashboard, its copy stops costing money. */
export async function deleteBunnyCopy(source: VideoSource | undefined): Promise<void> {
  if (!API_KEY || typeof source?.bunnyId !== 'string' || !GUID_RE.test(source.bunnyId)) return;
  await askBunny(`/${source.bunnyId}`, { method: 'DELETE' }).catch((err) =>
    console.warn('[bunny] copy not deleted:', err instanceof Error ? err.message : String(err))
  );
}
