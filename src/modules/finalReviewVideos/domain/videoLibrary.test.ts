import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  adminView,
  changeLibrary,
  isLibraryChange,
  studentView,
  toLibrary,
  type VideoLibrary,
} from '../../../../api/_videoLibraryTypes.ts';

const NOW = '2026-12-24T00:00:00.000Z';
const video = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  serviceId: '8',
  serviceKey: 'final_review',
  title: `فيديو ${id}`,
  order: 1,
  isPublished: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...extra,
});
const library = (): VideoLibrary =>
  toLibrary({
    items: [video('a', { groupFolder: 'لغة' }), video('b', { order: 2 })],
    folders: ['لغة', 'رياضة'],
    sources: { a: { driveFileId: 'drive-a' }, b: { driveFileId: 'drive-b' } },
  });
const change = (action: string, body: Record<string, unknown>, from = library()) =>
  changeLibrary(from, action, body, NOW);

describe('final review video library', () => {
  it('adds an uploaded video, and saving it again adds nothing', () => {
    const body = { item: video('c', { order: 3 }), source: { driveFileId: 'drive-c' } };
    const once = change('saveVideo', body);
    assert.deepEqual(once.items.map((i) => i.id), ['a', 'b', 'c']);
    assert.equal(once.sources.c.driveFileId, 'drive-c');
    assert.deepEqual(change('saveVideo', body, once), once);
  });

  it('refuses a video without a file, a title or the right service', () => {
    assert.throws(() => change('saveVideo', { item: video('c'), source: {} }), /BAD_REQUEST/);
    assert.throws(() => change('saveVideo', { item: video('c', { title: ' ' }), source: { driveFileId: 'x' } }), /BAD_REQUEST/);
    assert.throws(() => change('saveVideo', { item: video('c', { serviceId: '3' }), source: { driveFileId: 'x' } }), /BAD_REQUEST/);
  });

  it('never sends Drive file ids, and hides unpublished videos from students', () => {
    const hidden = change('updateVideo', { videoId: 'a', patch: { isPublished: false } });
    assert.deepEqual(studentView(hidden).items.map((i) => i.id), ['b']);
    assert.equal(adminView(hidden).items.length, 2);
    assert.doesNotMatch(JSON.stringify([studentView(hidden), adminView(hidden)]), /drive-/);
  });

  it('changes only the editable fields of one video', () => {
    const next = change('updateVideo', { videoId: 'a', patch: { title: 'جديد', id: 'z', createdAt: 'x' } });
    const a = next.items.find((i) => i.id === 'a');
    assert.equal(a?.title, 'جديد');
    assert.equal(a?.createdAt, '2026-12-01T00:00:00.000Z');
    assert.deepEqual(next.items.find((i) => i.id === 'b'), library().items[1]);
    assert.throws(() => change('updateVideo', { videoId: 'missing', patch: {} }), /BAD_REQUEST/);
  });

  it('moves a video into a folder and out of it', () => {
    const inside = change('updateVideo', { videoId: 'b', patch: { groupFolder: 'رياضة' } });
    assert.equal(inside.items.find((i) => i.id === 'b')?.groupFolder, 'رياضة');
    const outside = change('updateVideo', { videoId: 'b', patch: { groupFolder: '' } }, inside);
    assert.equal('groupFolder' in (outside.items.find((i) => i.id === 'b') ?? {}), false);
  });

  it('puts a video that ships with the site in the list the first time it is changed', () => {
    const next = change('updateVideo', { videoId: 's', patch: { isPublic: false }, base: video('s', { isPublic: true, order: -100 }) });
    assert.equal(next.items[0].id, 's');
    assert.equal(next.items[0].isPublic, false);
  });

  it('creates, renames and deletes folders without losing a video', () => {
    assert.deepEqual(change('createFolder', { name: ' لغة ' }).folders, ['لغة', 'رياضة']);
    assert.throws(() => change('createFolder', { name: ' ' }), /BAD_REQUEST/);
    const renamed = change('renameFolder', { from: 'لغة', to: 'عربي', bases: [video('s', { groupFolder: 'لغة' })] });
    assert.deepEqual(renamed.folders, ['عربي', 'رياضة']);
    assert.deepEqual(renamed.items.filter((i) => i.groupFolder === 'عربي').map((i) => i.id).sort(), ['a', 's']);
    const deleted = change('deleteFolder', { name: 'لغة' });
    assert.deepEqual(deleted.folders, ['رياضة']);
    assert.equal(deleted.items.length, 2);
    assert.equal(deleted.items.some((i) => i.groupFolder), false);
  });

  it('deletes a video with its file reference, and only that one', () => {
    const next = change('deleteVideo', { videoId: 'a' });
    assert.deepEqual(next.items.map((i) => i.id), ['b']);
    assert.deepEqual(Object.keys(next.sources), ['b']);
  });

  it('knows its own actions only', () => {
    assert.equal(isLibraryChange('saveVideo'), true);
    assert.equal(isLibraryChange('catalog'), false);
    assert.equal(isLibraryChange('constructor'), false);
  });
});
