import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOLDER_EXAMS_CACHE_TTL_MS,
  buildFolderExamsSnapshot,
  isFolderExamsCacheFresh,
  parseStoredFolderExams,
} from './folderExamsCacheCore.ts';

describe('FolderExamsCacheCore', () => {
  test('unknown folder is marked loading + unknown (never silently shows nothing)', () => {
    const snap = buildFolderExamsSnapshot(undefined, false, []);
    assert.equal(snap.loading, true);
    assert.equal(snap.known, false);
  });

  test('cached folder is instantly ready with its exams', () => {
    const exams = [{ id: 'e1', title: 'امتحان', questionCount: 5, linkedFolderId: 'مجلد', updatedAt: '2026-12-04' }];
    const snap = buildFolderExamsSnapshot(exams, false, []);
    assert.deepEqual(snap.exams, exams);
    assert.equal(snap.loading, false);
    assert.equal(snap.known, true);
  });

  test('primed folder with no exams resolves immediately as an empty, known list', () => {
    const snap = buildFolderExamsSnapshot(undefined, true, []);
    assert.deepEqual(snap.exams, []);
    assert.equal(snap.loading, false);
    assert.equal(snap.known, true);
  });

  test('freshness respects the TTL and rejects invalid timestamps', () => {
    assert.equal(isFolderExamsCacheFresh(1_000_000, 1_000_000 + FOLDER_EXAMS_CACHE_TTL_MS - 1), true);
    assert.equal(isFolderExamsCacheFresh(1_000_000, 1_000_000 + FOLDER_EXAMS_CACHE_TTL_MS), false);
    assert.equal(isFolderExamsCacheFresh(0, 5), false);
    assert.equal(isFolderExamsCacheFresh(Number.NaN, 5), false);
  });

  test('stored payload parses valid data and rejects stale/invalid payloads', () => {
    const valid = JSON.stringify({
      savedAt: Date.now(),
      folders: { 'مجلد تكنولوجيا': [{ id: 'e1', title: 'س', questionCount: 3, linkedFolderId: 'مجلد تكنولوجيا', updatedAt: '2026-12-04' }] },
    });
    const parsed = parseStoredFolderExams(valid, Date.now());
    assert.ok(parsed);
    assert.deepEqual(Object.keys(parsed.folders), ['مجلد تكنولوجيا']);

    assert.equal(parseStoredFolderExams(JSON.stringify({ savedAt: Date.now() - FOLDER_EXAMS_CACHE_TTL_MS - 1, folders: {} }), Date.now()), null);
    assert.equal(parseStoredFolderExams('not-json', Date.now()), null);
    assert.equal(parseStoredFolderExams(null, Date.now()), null);
  });
});
