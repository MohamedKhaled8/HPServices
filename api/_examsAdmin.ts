import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { VerifiedExamUser } from './_examsAuth.js';
import {
  allocateExamFolder,
  deleteDriveFile,
  ensureExamsDriveStructure,
  getDriveAccessToken,
} from './_examsDrive.js';
import {
  createExamInSupabase,
  deleteExamInSupabase,
  getExamByIdFromSupabase,
  linkExamFolderInSupabase,
  listAdminExamsFromSupabase,
  listExistingFolderCodesFromSupabase,
  updateExamInSupabase,
} from './_examsSupabase.js';
import {
  sanitizeQuestionsInput,
  validateExamForPublish,
  type ExamDocument,
  type ExamIndexEntry,
  type ExamSettings,
} from './_examsTypes.js';

export function toIndexEntry(doc: ExamDocument): ExamIndexEntry {
  return {
    id: doc.id,
    ...(doc.folderCode ? { folderCode: doc.folderCode } : {}),
    ...(doc.examFolderId ? { examFolderId: doc.examFolderId } : {}),
    title: doc.title,
    sourceFileName: doc.sourceFileName,
    sourceFileType: doc.sourceFileType,
    originalFileId: doc.originalFileId,
    isPublished: doc.isPublished,
    linkedFolderId: doc.linkedFolderId,
    linkedFolderName: doc.linkedFolderName,
    questionCount: doc.questions.length,
    needsReviewCount: doc.questions.filter((q) => q.needsReview).length,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function handleAdminExamAction(
  action: string,
  req: VercelRequest,
  res: VercelResponse,
  user: VerifiedExamUser
) {
  if (action === 'getFolders' && req.method === 'GET') {
    const token = await getDriveAccessToken();
    const drive = await ensureExamsDriveStructure(token);
    return res.status(200).json(drive);
  }

  if (action === 'listAdmin' && req.method === 'GET') {
    const exams = await listAdminExamsFromSupabase();
    return res.status(200).json({ exams });
  }

  if (action === 'getAdminExam' && req.method === 'GET') {
    const examId = String(req.query.examId || '').trim();
    if (!examId) throw new Error('BAD_REQUEST: معرف الامتحان مطلوب.');
    const doc = await getExamByIdFromSupabase(examId);
    if (!doc) return res.status(404).json({ error: 'Exam not found' });
    return res.status(200).json({ exam: doc });
  }

  // Called ONLY when uploading an original exam document (PDF/DOCX/XLSX/HTML) to Google Drive
  if (action === 'allocateFolder' && req.method === 'POST') {
    const [token, codes] = await Promise.all([
      getDriveAccessToken(),
      listExistingFolderCodesFromSupabase(),
    ]);
    const drive = await ensureExamsDriveStructure(token);
    const allocated = await allocateExamFolder(token, drive.rootFolderId, codes);
    return res.status(200).json(allocated);
  }

  if (action === 'createExam' && req.method === 'POST') {
    const body = req.body || {};
    const title = String(body.title || '').trim();
    if (!title) throw new Error('BAD_REQUEST: يجب إدخال عنوان للامتحان.');

    const questions = sanitizeQuestionsInput(body.questions);
    const settings: ExamSettings =
      body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    const wantPublished = Boolean(body.isPublished);
    if (wantPublished) {
      const errors = validateExamForPublish({ title, questions, settings });
      if (errors.length > 0) throw new Error(`BAD_REQUEST: ${errors[0]}`);
    }

    const now = new Date().toISOString();
    const id = `exam_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const originalFileId = String(body.originalFileId || '').trim();

    const doc: ExamDocument = {
      id,
      ...(body.folderCode ? { folderCode: String(body.folderCode).trim() } : {}),
      ...(body.examFolderId ? { examFolderId: String(body.examFolderId).trim() } : {}),
      title,
      sourceFileName: String(body.sourceFileName || '').trim(),
      sourceFileType: String(body.sourceFileType || (originalFileId ? 'uploaded' : 'manual')).trim(),
      originalFileId,
      isPublished: wantPublished,
      linkedFolderId: body.linkedFolderId ? String(body.linkedFolderId).trim() : null,
      linkedFolderName: body.linkedFolderName ? String(body.linkedFolderName).trim() : null,
      questions,
      parseWarnings: Array.isArray(body.parseWarnings) ? body.parseWarnings.map(String) : [],
      settings,
      createdAt: now,
      updatedAt: now,
      createdBy: user.email || user.uid,
    };

    const created = await createExamInSupabase(doc);
    return res.status(201).json({ exam: created, entry: toIndexEntry(created) });
  }

  if (action === 'updateExam' && req.method === 'POST') {
    const { examId, patch, expectedUpdatedAt } = req.body || {};
    if (!examId || typeof examId !== 'string') {
      throw new Error('BAD_REQUEST: معرف الامتحان مطلوب.');
    }

    const current = await getExamByIdFromSupabase(examId);
    if (!current) return res.status(404).json({ error: 'Exam not found' });

    const nextTitle = patch?.title !== undefined ? String(patch.title).trim() : current.title;
    const nextPublished =
      patch?.isPublished !== undefined ? Boolean(patch.isPublished) : current.isPublished;
    const nextQuestions =
      patch?.questions !== undefined ? sanitizeQuestionsInput(patch.questions) : current.questions;
    const nextSettings =
      patch?.settings !== undefined && typeof patch.settings === 'object'
        ? (patch.settings as ExamSettings)
        : current.settings;

    if (nextPublished) {
      const errors = validateExamForPublish({ title: nextTitle, questions: nextQuestions, settings: nextSettings });
      if (errors.length > 0) {
        throw new Error(`BAD_REQUEST: ${errors[0]}`);
      }
    }

    const updated = await updateExamInSupabase(
      examId,
      {
        title: nextTitle,
        isPublished: nextPublished,
        questions: patch?.questions !== undefined ? nextQuestions : undefined,
        settings: nextSettings,
      },
      expectedUpdatedAt
    );

    return res.status(200).json({ exam: updated, entry: toIndexEntry(updated) });
  }

  if (action === 'linkFolder' && req.method === 'POST') {
    const { examId, folderId, folderName } = req.body || {};
    if (!examId || typeof examId !== 'string') {
      throw new Error('BAD_REQUEST: معرف الامتحان مطلوب.');
    }

    const updated = await linkExamFolderInSupabase(
      examId,
      folderId ? String(folderId) : null,
      folderName ? String(folderName) : null
    );
    const exams = await listAdminExamsFromSupabase();
    return res.status(200).json({ exams, exam: updated });
  }

  if (action === 'deleteExam' && req.method === 'POST') {
    const { examId } = req.body || {};
    if (!examId || typeof examId !== 'string') {
      throw new Error('BAD_REQUEST: معرف الامتحان مطلوب.');
    }

    const deletedDriveRefs = await deleteExamInSupabase(examId);

    // Only touch Google Drive if this exam had an original uploaded document/folder
    if (deletedDriveRefs.examFolderId || deletedDriveRefs.originalFileId) {
      try {
        const token = await getDriveAccessToken();
        if (deletedDriveRefs.examFolderId) {
          await deleteDriveFile(token, deletedDriveRefs.examFolderId);
        } else if (deletedDriveRefs.originalFileId) {
          await deleteDriveFile(token, deletedDriveRefs.originalFileId);
        }
      } catch (driveErr) {
        console.warn('[api/exams] Non-fatal Drive cleanup error:', driveErr);
      }
    }

    const exams = await listAdminExamsFromSupabase();
    return res.status(200).json({ exams });
  }

  return res.status(400).json({ error: 'Unknown action' });
}
