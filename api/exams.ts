import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleAdminExamAction } from './_examsAdmin.js';
import { handleListAdminAttempts, handleMyAttempts, handleSubmitExam } from './_examsAttempts.js';
import { requireAdmin, verifyExamUser } from './_examsAuth.js';
import {
  getExamByIdFromSupabase,
  listPublishedExamsByFolderFromSupabase,
  listPublishedExamsGroupedByFolderFromSupabase,
} from './_examsSupabase.js';
import { stripAnswerKeyForStudent } from './_examsTypes.js';

function sendError(res: VercelResponse, err: unknown) {
  const msg = err instanceof Error ? err.message : 'Internal server error';
  const status = msg.startsWith('BAD_REQUEST')
    ? 400
    : msg.startsWith('UNAUTHORIZED')
      ? 401
      : msg.startsWith('FORBIDDEN')
        ? 403
        : msg.startsWith('NOT_FOUND')
          ? 404
          : msg.startsWith('CONFLICT')
            ? 409
            : msg.startsWith('CONFIG_ERROR') || msg.startsWith('SCHEMA_ERROR')
              ? 503
              : 500;
  if (status >= 500) {
    console.error('[api/exams]', err);
  }
  return res.status(status).json({ error: msg.replace(/^[A-Z_]+:\s*/, '') });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const action = String(req.query.action || req.body?.action || '').trim();
  if (!action) {
    return res.status(400).json({ error: 'Missing action parameter' });
  }

  try {
    if (action === 'getByFolder' && req.method === 'GET') {
      const folderId = String(req.query.folderId || '').trim();
      const matches = folderId ? await listPublishedExamsByFolderFromSupabase(folderId) : [];
      return res.status(200).json({
        hasExam: matches.length > 0,
        exams: matches,
        exam: matches[0] || null,
      });
    }

    // Batch prefetch used by the student videos page: one request for all folders.
    if (action === 'listByFolders' && req.method === 'GET') {
      const folders = await listPublishedExamsGroupedByFolderFromSupabase();
      return res.status(200).json({ folders });
    }

    const user = await verifyExamUser(req);

    if (action === 'getForTaking' && req.method === 'GET') {
      const examId = String(req.query.examId || '').trim();
      if (!examId) {
        return res.status(400).json({ error: 'معرف الامتحان مطلوب.' });
      }
      const doc = await getExamByIdFromSupabase(examId);
      if (!doc || (!doc.isPublished && !user.isAdmin)) {
        return res.status(404).json({ error: 'Exam not found or not published' });
      }
      return res.status(200).json({ exam: stripAnswerKeyForStudent(doc) });
    }

    if (action === 'submit' && req.method === 'POST') {
      return await handleSubmitExam(req, res, user);
    }

    if (action === 'myAttempts' && req.method === 'GET') {
      return await handleMyAttempts(req, res, user);
    }

    requireAdmin(user);

    if (action === 'listAttempts' && req.method === 'GET') {
      return await handleListAdminAttempts(req, res);
    }

    return await handleAdminExamAction(action, req, res, user);
  } catch (err) {
    return sendError(res, err);
  }
}
