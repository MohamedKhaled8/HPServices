import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { VerifiedExamUser } from './_examsAuth.js';
import {
  getExamByIdFromSupabase,
  getExamTitlesMapFromSupabase,
  listStudentAttemptsFromSupabase,
  recordExamAttemptInSupabase,
  type ExamAttemptRow,
} from './_examsSupabase.js';
import { gradeExamSubmission } from './_examsTypes.js';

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
