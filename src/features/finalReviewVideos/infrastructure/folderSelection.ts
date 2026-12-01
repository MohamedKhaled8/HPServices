import type { DriveFolderLookup } from '../domain/types.ts';
import { VIDEOS_FOLDER_NAME } from '../domain/constants.ts';

/** Reuse the first existing فيديوز folder. Never allocate one folder per video. */
export function pickExistingVideosFolder(folders: DriveFolderLookup[]): DriveFolderLookup | null {
  return folders.find((folder) => folder.name === VIDEOS_FOLDER_NAME) ?? null;
}
