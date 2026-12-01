import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  initialVideoUploadState,
  videoUploadReducer,
} from './videoUploadStateMachine.ts';

test('videoUploadReducer: transitions cleanly through folder check -> upload -> save -> success', () => {
  let state = videoUploadReducer(initialVideoUploadState, {
    type: 'SET_DRAFT',
    patch: { title: 'محاضرة 1', description: 'شرح' },
  });
  assert.equal(state.draft.title, 'محاضرة 1');

  state = videoUploadReducer(state, { type: 'START_CHECKING_FOLDER', totalBytes: 1000 });
  assert.equal(state.status, 'checking_folder');

  state = videoUploadReducer(state, { type: 'FOLDER_RESOLVED', folderId: 'fld_1' });
  assert.equal(state.folderId, 'fld_1');

  state = videoUploadReducer(state, { type: 'START_UPLOADING' });
  assert.equal(state.status, 'uploading');

  state = videoUploadReducer(state, {
    type: 'UPLOAD_PROGRESS',
    bytesUploaded: 500,
    totalBytes: 1000,
    progress: 50,
  });
  assert.equal(state.progress, 50);

  state = videoUploadReducer(state, { type: 'START_SAVING_DB' });
  assert.equal(state.status, 'saving_db');
  assert.equal(state.progress, 100);

  state = videoUploadReducer(state, {
    type: 'SUCCEED',
    video: {
      id: 'frv_1',
      serviceId: '8',
      serviceKey: 'final_review',
      title: 'محاضرة 1',
      description: 'شرح',
      fileName: 'lec1.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 1000,
      folderName: 'فيديوز',
      order: 1,
      isPublished: true,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      createdBy: 'admin',
    },
  });
  assert.equal(state.status, 'success');
  assert.equal(state.lastUploadedVideo?.id, 'frv_1');
});

test('videoUploadReducer: preserves resumable session URI and draft on offline pause or error', () => {
  let state = videoUploadReducer(initialVideoUploadState, {
    type: 'SET_DRAFT',
    patch: { title: 'فيديو مهم' },
  });
  state = videoUploadReducer(state, {
    type: 'PAUSE_OFFLINE',
    message: 'offline',
    sessionUri: 'https://upload.example/session/abc',
    bytesUploaded: 2048,
  });

  assert.equal(state.status, 'paused_offline');
  assert.equal(state.errorKind, 'offline');
  assert.equal(state.resumableSessionUri, 'https://upload.example/session/abc');
  assert.equal(state.bytesUploaded, 2048);
  assert.equal(state.draft.title, 'فيديو مهم');
});
