import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getAuth } from 'firebase-admin/auth';
import type { VerifiedExamUser } from './_examsAuth.js';
import {
  getExamByIdFromSupabase,
  getExamTitlesMapFromSupabase,
  listAdminAttemptsFromSupabase,
  listStudentAttemptsFromSupabase,
  recordExamAttemptInSupabase,
  type ExamAttemptRow,
} from './_examsSupabase.js';
import { gradeExamSubmission } from './_examsTypes.js';
import { initTelemetryFirebaseAdmin } from './telemetry/_shared.js';

interface StudentProfileInfo {
  name: string;
  email: string;
}

async function resolveStudentProfiles(uids: string[]): Promise<Map<string, StudentProfileInfo>> {
  const map = new Map<string, StudentProfileInfo>();
  if (uids.length === 0) return map;

  const uniqueUids = Array.from(new Set(uids.filter(Boolean))).slice(0, 100);
  try {
    initTelemetryFirebaseAdmin();
    const authRes = await getAuth().getUsers(uniqueUids.map((uid) => ({ uid })));
    for (const u of authRes.users) {
      map.set(u.uid, {
        name: u.displayName || u.email || u.uid,
        email: u.email || '',
      });
    }
  } catch {
    // Fallback cleanly to UID if Auth batch lookup unavailable
  }

  return map;
}

export async function handleSubmitExam(
  req: VercelRequest,
  res: VercelResponse,
  user: VerifiedExamUser
) {
  const { examId, answers, submissionId } = (req.body || {}) as {
    examId?: string;
    answers?: Record<string, string[]>;
    submissionId?: string;
  };
  if (!examId || typeof examId !== 'string') {
    throw new Error('BAD_REQUEST: معرف الامتحان مطلوب.');
  }

  const doc = await getExamByIdFromSupabase(examId);
  if (!doc || (!doc.isPublished && !user.isAdmin)) {
    return res.status(404).json({ error: 'Exam not found or not published' });
  }

  const sanitizedAnswers: Record<string, string[]> = {};
  if (answers && typeof answers === 'object') {
    for (const q of doc.questions) {
      const sel = answers[q.id];
      if (Array.isArray(sel)) {
        sanitizedAnswers[q.id] = Array.from(
          new Set(sel.map((id) => String(id).trim()).filter(Boolean))
        );
      }
    }
  }

  const graded = gradeExamSubmission(doc, sanitizedAnswers);
  const savedAttempt: ExamAttemptRow = await recordExamAttemptInSupabase({
    studentId: user.uid,
    examId: doc.id,
    videoFolderKey: doc.linkedFolderId || null,
    answers: sanitizedAnswers,
    score: graded.score,
    totalQuestions: graded.total,
    percentage: graded.percentage,
    submissionId: typeof submissionId === 'string' ? submissionId : undefined,
  });

  return res.status(200).json({
    result: {
      ...graded,
      attemptId: savedAttempt.id,
      attemptNumber: savedAttempt.attempt_number,
      submittedAt: savedAttempt.submitted_at,
    },
  });
}

export async function handleMyAttempts(
  req: VercelRequest,
  res: VercelResponse,
  user: VerifiedExamUser
) {
  const examId = req.query.examId ? String(req.query.examId).trim() : undefined;
  const attempts = await listStudentAttemptsFromSupabase(user.uid, examId);
  const titleMap = await getExamTitlesMapFromSupabase(attempts.map((a) => a.exam_id));

  return res.status(200).json({
    attempts: attempts.map((a) => ({
      id: a.id,
      examId: a.exam_id,
      examTitle: titleMap.get(a.exam_id) || a.exam_id,
      videoFolderKey: a.video_folder_key,
      attemptNumber: a.attempt_number,
      answers: a.answers,
      score: a.score,
      totalQuestions: a.total_questions,
      percentage: Number(a.percentage),
      submittedAt: a.submitted_at,
    })),
  });
}

export async function handleListAdminAttempts(req: VercelRequest, res: VercelResponse) {
  const examId = req.query.examId ? String(req.query.examId).trim() : undefined;
  const studentId = req.query.studentId ? String(req.query.studentId).trim() : undefined;
  const videoFolderKey = req.query.videoFolderKey
    ? String(req.query.videoFolderKey).trim()
    : undefined;

  const attempts = await listAdminAttemptsFromSupabase({ examId, studentId, videoFolderKey });
  const [titleMap, profiles] = await Promise.all([
    getExamTitlesMapFromSupabase(attempts.map((a) => a.exam_id)),
    resolveStudentProfiles(attempts.map((a) => a.student_id)),
  ]);

  return res.status(200).json({
    attempts: attempts.map((a) => {
      const profile = profiles.get(a.student_id);
      return {
        id: a.id,
        studentId: a.student_id,
        studentName: profile?.name || a.student_id,
        studentEmail: profile?.email || '',
        examId: a.exam_id,
        examTitle: titleMap.get(a.exam_id) || a.exam_id,
        videoFolderKey: a.video_folder_key,
        attemptNumber: a.attempt_number,
        answers: a.answers,
        score: a.score,
        totalQuestions: a.total_questions,
        percentage: Number(a.percentage),
        submittedAt: a.submitted_at,
      };
    }),
  });
}
