/** The final review video list and the changes the dashboard makes to it. Pure rules: no database, no network. */

export const FINAL_REVIEW_SERVICE_ID = '8';
const FINAL_REVIEW_SERVICE_KEY = 'final_review';

export interface VideoItem {
  id: string;
  serviceId: string;
  title: string;
  groupFolder?: string;
  order?: number;
  isPublished?: boolean;
  isPublic?: boolean;
  createdAt: string;
  updatedAt?: string;
  [key: string]: unknown;
}

/** Where a video's file is on Google Drive. Never sent to students. */
export interface VideoSource {
  driveFileId: string;
  [key: string]: unknown;
}

export interface VideoLibrary {
  items: VideoItem[];
  folders: string[];
  sources: Record<string, VideoSource>;
}

const clean = (value: unknown): string => String(value ?? '').trim();
const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const uniqueNames = (names: unknown[]): string[] => Array.from(new Set(names.map(clean).filter(Boolean)));

const isVideoItem = (value: unknown): value is VideoItem =>
  isObject(value) && clean(value.id) !== '' && String(value.serviceId) === FINAL_REVIEW_SERVICE_ID;

const byOrder = (a: VideoItem, b: VideoItem) =>
  (a.order ?? 0) - (b.order ?? 0) || clean(b.createdAt).localeCompare(clean(a.createdAt));

/** A library from stored data, dropping anything that is not a video of this service. */
export function toLibrary(data: unknown): VideoLibrary {
  const raw = isObject(data) ? data : {};
  const sources = isObject(raw.sources) ? raw.sources : {};
  return {
    items: (Array.isArray(raw.items) ? raw.items : []).filter(isVideoItem).sort(byOrder),
    folders: uniqueNames(Array.isArray(raw.folders) ? raw.folders : []),
    sources: Object.fromEntries(
      Object.entries(sources).filter((entry): entry is [string, VideoSource] => isObject(entry[1]) && clean(entry[1].driveFileId) !== '')
    ),
  };
}

/** What the dashboard sees: every video, without the Drive file ids. */
export const adminView = ({ items, folders }: VideoLibrary) => ({ items, folders });

export const studentView = ({ items, folders }: VideoLibrary) => ({
  items: items.filter((item) => item.isPublished !== false),
  folders,
});

type Action = Record<string, unknown>;

const bad = (message: string): never => {
  throw new Error(`BAD_REQUEST: ${message}`);
};

function saveVideo(library: VideoLibrary, body: Action): VideoLibrary {
  const { item, source } = body;
  if (!isVideoItem(item) || item.serviceKey !== FINAL_REVIEW_SERVICE_KEY) return bad('بيانات الفيديو غير مكتملة.');
  if (!clean(item.title)) return bad('يرجى إدخال عنوان الفيديو.');
  if (!isObject(source) || !clean(source.driveFileId)) return bad('ملف الفيديو غير معروف على Google Drive.');
  // Saved again after a cut connection: what is already known about the same file stays.
  const known = library.sources[item.id];
  const kept = known?.driveFileId === source.driveFileId ? known : {};
  return {
    ...library,
    items: [item, ...library.items.filter((other) => other.id !== item.id)],
    sources: { ...library.sources, [item.id]: { ...kept, ...source } as VideoSource },
  };
}

const EDITABLE = ['title', 'description', 'isPublished', 'isPublic', 'order', 'groupFolder'];

function updateVideo(library: VideoLibrary, body: Action, now: string): VideoLibrary {
  const videoId = clean(body.videoId);
  // A video that ships with the site joins the list the first time it is changed.
  const base = library.items.some((item) => item.id === videoId) ? [] : [body.base].filter(isVideoItem);
  const items = [...base, ...library.items];
  if (!items.some((item) => item.id === videoId)) return bad('الفيديو غير موجود.');
  const patch = Object.fromEntries(
    Object.entries(isObject(body.patch) ? body.patch : {}).filter(([key]) => EDITABLE.includes(key))
  );
  if ('title' in patch && !clean(patch.title)) return bad('يرجى إدخال عنوان الفيديو.');
  return {
    ...library,
    items: items.map((item) => {
      if (item.id !== videoId) return item;
      const { groupFolder, ...changed } = { ...item, ...patch, updatedAt: now } as VideoItem;
      return clean(groupFolder) ? { ...changed, groupFolder: clean(groupFolder) } as VideoItem : changed as VideoItem;
    }),
  };
}

function renameFolder(library: VideoLibrary, body: Action, now: string): VideoLibrary {
  const from = clean(body.from);
  const to = clean(body.to);
  if (!from || !to) return bad('اسم المجلد مطلوب.');
  const shipped = (Array.isArray(body.bases) ? body.bases : [])
    .filter(isVideoItem)
    .filter((base) => base.groupFolder === from && !library.items.some((item) => item.id === base.id));
  return {
    ...library,
    folders: uniqueNames([...library.folders.map((name) => (name === from ? to : name)), to]),
    items: [...shipped, ...library.items].map((item) =>
      item.groupFolder === from ? { ...item, groupFolder: to, updatedAt: now } : item
    ),
  };
}

function deleteFolder(library: VideoLibrary, body: Action): VideoLibrary {
  const name = clean(body.name);
  return {
    ...library,
    folders: library.folders.filter((folder) => folder !== name),
    items: library.items.map((item) => {
      if (item.groupFolder !== name) return item;
      const { groupFolder: _removed, ...rest } = item;
      return rest as VideoItem;
    }),
  };
}

function deleteVideo(library: VideoLibrary, body: Action): VideoLibrary {
  const videoId = clean(body.videoId);
  const { [videoId]: _removed, ...sources } = library.sources;
  return { ...library, items: library.items.filter((item) => item.id !== videoId), sources };
}

const CHANGES: Record<string, (library: VideoLibrary, body: Action, now: string) => VideoLibrary> = {
  saveVideo,
  updateVideo,
  createFolder: (library, body) =>
    clean(body.name)
      ? { ...library, folders: uniqueNames([...library.folders, body.name]) }
      : bad('اسم المجلد مطلوب.'),
  renameFolder,
  deleteFolder,
  deleteVideo,
};

export const isLibraryChange = (action: string): boolean => Object.prototype.hasOwnProperty.call(CHANGES, action);

/** The library after one change from the dashboard. Doing the same change twice gives the same library. */
export const changeLibrary = (library: VideoLibrary, action: string, body: Action, now: string): VideoLibrary =>
  toLibrary(CHANGES[action](library, body, now));
