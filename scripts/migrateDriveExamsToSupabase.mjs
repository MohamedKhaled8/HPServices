import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config({ path: '.env' });
dotenv.config({ path: '.env.local', override: true });

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

async function getDriveAccessToken() {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID || process.env.VITE_GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret =
    process.env.GOOGLE_DRIVE_CLIENT_SECRET || process.env.VITE_GOOGLE_DRIVE_CLIENT_SECRET;
  const refreshToken =
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN || process.env.VITE_GOOGLE_DRIVE_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Missing Google Drive OAuth credentials in .env/.env.local');
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Drive token refresh failed (${res.status})`);
  const data = await res.json();
  return data.access_token;
}

async function findDriveItem(token, name, mimeType, parentId = null) {
  const parts = [`name = '${name.replace(/'/g, "\\'")}'`, `mimeType = '${mimeType}'`, 'trashed = false'];
  if (parentId) parts.push(`'${parentId}' in parents`);
  const params = new URLSearchParams({
    q: parts.join(' and '),
    fields: 'files(id,name)',
    pageSize: '5',
    spaces: 'drive',
  });
  const res = await fetch(`${DRIVE_FILES_URL}?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Drive search failed (${res.status})`);
  const data = await res.json();
  return data.files?.[0]?.id || null;
}

async function readDriveJson(token, fileId) {
  const res = await fetch(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Failed to read Drive file ${fileId} (${res.status})`);
  return res.json();
}

async function main() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }

  const sb = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Verify target tables exist in Supabase
  for (const table of ['exams', 'exam_questions', 'exam_choices', 'exam_folder_links']) {
    const check = await sb.from(table).select('id').limit(1);
    if (check.error) {
      throw new Error(
        `Supabase table '${table}' is not ready (${check.error.message}). Run supabase/migrations/20261209_exams_schema.sql first.`
      );
    }
  }

  // 2. Read Google Drive exam-index.json (read-only)
  const token = await getDriveAccessToken();
  const parentId =
    process.env.GOOGLE_DRIVE_EXAMS_PARENT_ID ||
    process.env.VITE_GOOGLE_DRIVE_VIDEOS_PARENT_ID ||
    null;
  const rootFolderId = await findDriveItem(token, 'الامتحانات', FOLDER_MIME, parentId);
  if (!rootFolderId) {
    console.log('No الامتحانات folder found on Google Drive. Nothing to migrate.');
    return;
  }

  const indexFileId = await findDriveItem(token, 'exam-index.json', 'application/json', rootFolderId);
  if (!indexFileId) {
    console.log('No exam-index.json found on Google Drive. Nothing to migrate.');
    return;
  }

  const index = await readDriveJson(token, indexFileId);
  const entries = Array.isArray(index?.exams) ? index.exams : [];
  console.log(`Found ${entries.length} exam(s) in Drive exam-index.json.`);

  let migratedCount = 0;
  for (const entry of entries) {
    const doc = entry.dataFileId ? await readDriveJson(token, entry.dataFileId) : entry;
    const examId = String(doc.id || entry.id);
    const questions = Array.isArray(doc.questions) ? doc.questions : [];

    // Upsert exam row
    const { error: examErr } = await sb.from('exams').upsert(
      {
        id: examId,
        folder_code: doc.folderCode || entry.folderCode || null,
        exam_folder_id: doc.examFolderId || entry.examFolderId || null,
        title: String(doc.title || entry.title || 'Untitled Exam'),
        source_file_name: String(doc.sourceFileName || entry.sourceFileName || ''),
        source_file_type: String(doc.sourceFileType || 'manual'),
        original_file_id: String(doc.originalFileId || entry.originalFileId || ''),
        is_published: Boolean(doc.isPublished ?? entry.isPublished),
        linked_folder_id: doc.linkedFolderId ?? entry.linkedFolderId ?? null,
        linked_folder_name: doc.linkedFolderName ?? entry.linkedFolderName ?? null,
        parse_warnings: Array.isArray(doc.parseWarnings) ? doc.parseWarnings : [],
        settings: doc.settings && typeof doc.settings === 'object' ? doc.settings : {},
        created_by: String(doc.createdBy || ''),
        created_at: doc.createdAt || entry.createdAt || new Date().toISOString(),
        updated_at: doc.updatedAt || entry.updatedAt || new Date().toISOString(),
      },
      { onConflict: 'id' }
    );
    if (examErr) throw new Error(`Failed upserting exam ${examId}: ${examErr.message}`);

    // Replace questions & choices idempotently while preserving IDs
    const { error: delQErr } = await sb.from('exam_questions').delete().eq('exam_id', examId);
    if (delQErr) throw new Error(`Failed clearing questions for ${examId}: ${delQErr.message}`);

    if (questions.length > 0) {
      const qRows = questions.map((q, idx) => ({
        id: String(q.id),
        exam_id: examId,
        type: String(q.type || 'single_choice'),
        text: String(q.text || ''),
        question_order: idx,
        needs_review: Boolean(q.needsReview),
        review_reason: q.reviewReason ? String(q.reviewReason) : null,
      }));
      const { error: qInsErr } = await sb.from('exam_questions').insert(qRows);
      if (qInsErr) throw new Error(`Failed inserting questions for ${examId}: ${qInsErr.message}`);

      const cRows = [];
      for (const q of questions) {
        const correctSet = new Set(Array.isArray(q.correctChoiceIds) ? q.correctChoiceIds.map(String) : []);
        const choices = Array.isArray(q.choices) ? q.choices : [];
        choices.forEach((c, cIdx) => {
          cRows.push({
            id: String(c.id),
            question_id: String(q.id),
            exam_id: examId,
            text: String(c.text || ''),
            is_correct: correctSet.has(String(c.id)),
            choice_order: cIdx,
          });
        });
      }
      if (cRows.length > 0) {
        const { error: cInsErr } = await sb.from('exam_choices').insert(cRows);
        if (cInsErr) throw new Error(`Failed inserting choices for ${examId}: ${cInsErr.message}`);
      }
    }

    // Sync folder link
    const linkedFolderId = doc.linkedFolderId ?? entry.linkedFolderId ?? null;
    const linkedFolderName = doc.linkedFolderName ?? entry.linkedFolderName ?? null;
    await sb.from('exam_folder_links').delete().eq('exam_id', examId);
    if (linkedFolderId) {
      const { error: linkErr } = await sb.from('exam_folder_links').insert({
        exam_id: examId,
        folder_id: String(linkedFolderId),
        folder_name: String(linkedFolderName || linkedFolderId),
      });
      if (linkErr) throw new Error(`Failed inserting folder link for ${examId}: ${linkErr.message}`);
    }

    // Verify migrated record
    const { data: verifyExam } = await sb.from('exams').select('id, title, is_published, linked_folder_id').eq('id', examId).single();
    const { count: qCount } = await sb.from('exam_questions').select('id', { count: 'exact', head: true }).eq('exam_id', examId);
    if (!verifyExam || qCount !== questions.length) {
      throw new Error(`Verification mismatch for ${examId}: expected ${questions.length} questions, got ${qCount}`);
    }
    console.log(`✔ Migrated & verified ${examId} ("${verifyExam.title}"): ${qCount} questions, folder=${verifyExam.linked_folder_id || 'none'}`);
    migratedCount += 1;
  }

  console.log(`\nMigration complete: ${migratedCount}/${entries.length} exams migrated and verified. Original Drive files preserved untouched.`);
}

main().catch((err) => {
  console.error('MIGRATION FAILED:', err.message);
  process.exit(1);
});
