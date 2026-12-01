import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GoogleDriveVideoStorageProvider } from './googleDriveVideosStorage.ts';
import { FINAL_REVIEW_VIDEOS_FOLDER_NAME } from '../domain/constants.ts';

test('ensureVideosFolder: reuses existing فيديوز folder without creating a new one', async () => {
  let postCount = 0;
  const provider = new GoogleDriveVideoStorageProvider({
    getTokenImpl: async () => 'fake-token',
    fetchImpl: async (_url, init) => {
      if (init?.method === 'POST') {
        postCount += 1;
      }
      return new Response(
        JSON.stringify({
          files: [{ id: 'folder_existing_123', name: FINAL_REVIEW_VIDEOS_FOLDER_NAME }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  const folderId = await provider.ensureVideosFolder();
  assert.equal(folderId, 'folder_existing_123');
  assert.equal(postCount, 0);
});

test('ensureVideosFolder: creates فيديوز folder once when missing and deduplicates concurrent calls', async () => {
  let createCount = 0;
  const provider = new GoogleDriveVideoStorageProvider({
    getTokenImpl: async () => 'fake-token',
    fetchImpl: async (_url, init) => {
      if (init?.method === 'GET') {
        return new Response(JSON.stringify({ files: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (init?.method === 'POST') {
        createCount += 1;
        const body = JSON.parse(String(init.body || '{}'));
        assert.equal(body.name, FINAL_REVIEW_VIDEOS_FOLDER_NAME);
        assert.equal(body.mimeType, 'application/vnd.google-apps.folder');
        return new Response(
          JSON.stringify({ id: 'folder_created_456', name: FINAL_REVIEW_VIDEOS_FOLDER_NAME }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    },
  });

  const [id1, id2] = await Promise.all([
    provider.ensureVideosFolder(),
    provider.ensureVideosFolder(),
  ]);
  assert.equal(id1, 'folder_created_456');
  assert.equal(id2, 'folder_created_456');
  assert.equal(createCount, 1);
});
