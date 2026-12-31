/**
 * Where the final review video list lives: one entry in Supabase, with a second copy in the realtime database.
 * Firestore is not involved, so its daily limit cannot stop an upload or hide a video.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { siteCopy } from './_siteDatabase.js';
import { getTelemetryDb } from './telemetry/_shared.js';
import { changeLibrary, toLibrary, type VideoLibrary } from './_videoLibraryTypes.js';

const PARENT = 'videoLibrary';
const ID = 'main';
const PATH = `${PARENT}/${ID}`;
const BACKUP_REF = 'finalReview_cache/library';
const BACKUP_WAIT_MS = 4000;

interface Stored {
  library: VideoLibrary;
  version: string;
}

async function readRow(sb: SupabaseClient): Promise<Stored | null> {
  const { data, error } = await sb.from('site_docs').select('data, updated_at').eq('path', PATH).maybeSingle();
  if (error) throw new Error(`videoLibrary: ${error.message}`);
  return data ? { library: toLibrary(data.data), version: data.updated_at as string } : null;
}

/** The list as it was in Firestore, taken from the site's existing copy the first time only. */
async function firstLibrary(sb: SupabaseClient): Promise<VideoLibrary> {
  const [list, sources] = await Promise.all([
    sb.from('site_docs').select('data').eq('path', 'config/finalReviewVideos').maybeSingle(),
    sb.from('site_docs').select('id, data').eq('parent', 'finalReviewVideoSources'),
  ]);
  const error = list.error || sources.error;
  if (error) throw new Error(`videoLibrary: ${error.message}`);
  if (!list.data) throw new Error('videoLibrary: the copied video list is missing');
  return toLibrary({ ...list.data.data, sources: Object.fromEntries((sources.data ?? []).map((row) => [row.id, row.data])) });
}

async function readStored(sb: SupabaseClient): Promise<Stored> {
  const row = await readRow(sb);
  if (row) return row;
  const { error } = await sb
    .from('site_docs')
    .upsert({ path: PATH, parent: PARENT, id: ID, data: await firstLibrary(sb) }, { onConflict: 'path', ignoreDuplicates: true });
  if (error) throw new Error(`videoLibrary: ${error.message}`);
  const created = await readRow(sb);
  if (!created) throw new Error('videoLibrary: could not be created');
  return created;
}

const within = <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
};

export async function readVideoLibrary(): Promise<VideoLibrary> {
  try {
    return (await readStored(siteCopy())).library;
  } catch (err) {
    console.warn('[videoLibrary] using the second copy:', err instanceof Error ? err.message : String(err));
    const saved = (await within(getTelemetryDb().ref(BACKUP_REF).get(), BACKUP_WAIT_MS)).val() as { json?: string } | null;
    if (!saved?.json) throw err;
    return toLibrary(JSON.parse(saved.json));
  }
}

/** Applies one change to the newest list; two changes at the same moment are both kept. */
export async function editVideoLibrary(
  edit: (library: VideoLibrary, now: string) => VideoLibrary
): Promise<{ before: VideoLibrary; after: VideoLibrary }> {
  const sb = siteCopy();
  for (let attempt = 0; attempt < 6; attempt++) {
    const { library: before, version } = await readStored(sb);
    const now = new Date().toISOString();
    const after = edit(before, now);
    if (after === before) return { before, after };
    const { data, error } = await sb
      .from('site_docs')
      .update({ data: after, updated_at: now })
      .eq('path', PATH)
      .eq('updated_at', version)
      .select('path');
    if (error) throw new Error(`videoLibrary: ${error.message}`);
    if (data.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 150));
      continue;
    }
    await within(getTelemetryDb().ref(BACKUP_REF).set({ json: JSON.stringify(after), updatedAt: Date.now() }), BACKUP_WAIT_MS).catch(
      (err) => console.warn('[videoLibrary] second copy not updated:', err instanceof Error ? err.message : String(err))
    );
    return { before, after };
  }
  throw new Error('videoLibrary: too many changes at once');
}

/** One change asked for by the dashboard. */
export const changeVideoLibrary = (action: string, body: Record<string, unknown>) =>
  editVideoLibrary((library, now) => changeLibrary(library, action, body, now));
