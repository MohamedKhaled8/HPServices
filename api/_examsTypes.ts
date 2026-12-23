export type ExamQuestionType = 'true_false' | 'single_choice' | 'multiple_choice';

export interface ExamChoice {
  id: string;
  text: string;
}

export interface ExamQuestion {
  id: string;
  type: ExamQuestionType;
  text: string;
  choices: ExamChoice[];
  correctChoiceIds: string[];
  needsReview?: boolean;
  reviewReason?: string;
}

export interface ExamSettings {
  randomizeOrder?: boolean;
  /** The uploaded HTML page, shown to students as it is. */
  page?: string;
  /** The site could not read the page's questions: it is shown as it is, and no result is saved. */
  pageOnly?: boolean;
  [key: string]: unknown;
}

export interface ExamDocument {
  id: string;
  folderCode?: string;
  examFolderId?: string;
  title: string;
  sourceFileName: string;
  sourceFileType: string;
  originalFileId: string;
  dataFileId?: string;
  isPublished: boolean;
  linkedFolderId: string | null;
  linkedFolderName: string | null;
  questions: ExamQuestion[];
  parseWarnings: string[];
  settings?: ExamSettings;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface ExamIndexEntry {
  id: string;
  folderCode?: string;
  examFolderId?: string;
  title: string;
  sourceFileName: string;
  sourceFileType?: string;
  originalFileId: string;
  dataFileId?: string;
  isPublished: boolean;
  linkedFolderId: string | null;
  linkedFolderName: string | null;
  questionCount: number;
  needsReviewCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExamIndexFile {
  version: number;
  updatedAt: string;
  exams: ExamIndexEntry[];
}

export interface ExamQuestionReview {
  questionId: string;
  questionText: string;
  type: ExamQuestionType;
  choices: ExamChoice[];
  selectedChoiceIds: string[];
  correctChoiceIds: string[];
  isCorrect: boolean;
  answered: boolean;
}

const ALLOWED_TYPES = new Set<ExamQuestionType>(['true_false', 'single_choice', 'multiple_choice']);

function normalizeSelection(ids: string[] | undefined): string[] {
  if (!Array.isArray(ids)) return [];
  return Array.from(new Set(ids.map((id) => String(id).trim()).filter(Boolean))).sort();
}

export function sanitizeQuestionsInput(raw: unknown): ExamQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, idx) => {
    const q = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const rawType = String(q.type || 'single_choice') as ExamQuestionType;
    const type: ExamQuestionType = ALLOWED_TYPES.has(rawType) ? rawType : 'single_choice';
    const qId = String(q.id || `q_${Date.now().toString(36)}_${idx}`).trim();

    let choices: ExamChoice[] = Array.isArray(q.choices)
      ? q.choices.map((c, cIdx) => {
          const rec = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
          return {
            id: String(rec.id || `${qId}_c${cIdx}`).trim(),
            text: String(rec.text || '').trim(),
          };
        })
      : [];

    if (type === 'true_false') {
      const firstId = choices[0]?.id || `${qId}_t`;
      const secondId = choices[1]?.id || `${qId}_f`;
      choices = [
        { id: firstId, text: 'صح' },
        { id: secondId, text: 'غلط' },
      ];
    }

    const validIds = new Set(choices.map((c) => c.id));
    let correctChoiceIds = normalizeSelection(q.correctChoiceIds as string[]).filter((id) =>
      validIds.has(id)
    );
    if (type !== 'multiple_choice' && correctChoiceIds.length > 1) {
      correctChoiceIds = [correctChoiceIds[0]];
    }

    return {
      id: qId,
      type,
      text: String(q.text || '').trim(),
      choices,
      correctChoiceIds,
      needsReview: Boolean(q.needsReview),
      ...(q.reviewReason ? { reviewReason: String(q.reviewReason) } : {}),
    };
  });
}

export function validateExamForPublish(exam: Pick<ExamDocument, 'title' | 'questions' | 'settings'>): string[] {
  const errors: string[] = [];
  if (!exam.title.trim()) errors.push('يجب إدخال عنوان للامتحان قبل النشر.');
  if (exam.settings?.page && exam.settings.pageOnly) return errors;
  if (!Array.isArray(exam.questions) || exam.questions.length === 0) {
    errors.push('لا يمكن نشر امتحان بدون أسئلة.');
    return errors;
  }

  exam.questions.forEach((q, idx) => {
    const num = idx + 1;
    if (!q.text.trim()) errors.push(`السؤال ${num} بدون نص.`);
    if (!ALLOWED_TYPES.has(q.type)) errors.push(`نوع السؤال ${num} غير مدعوم.`);
    const nonEmptyChoices = q.choices.filter((c) => c.text.trim().length > 0);
    if (nonEmptyChoices.length < 2) {
      errors.push(`السؤال ${num} يجب أن يحتوي على اختيارين غير فارغين على الأقل.`);
    }
    const validIds = new Set(nonEmptyChoices.map((c) => c.id));
    const validCorrect = q.correctChoiceIds.filter((id) => validIds.has(id));
    if (validCorrect.length === 0) {
      errors.push(`السؤال ${num} لم تُحدد له إجابة صحيحة.`);
    } else if (q.type !== 'multiple_choice' && validCorrect.length !== 1) {
      errors.push(`السؤال ${num} يجب أن يحتوي على إجابة صحيحة واحدة فقط.`);
    }
  });

  return errors;
}

export function gradeExamSubmission(
  exam: Pick<ExamDocument, 'id' | 'title' | 'questions'>,
  answers: Record<string, string[]>
) {
  const results: ExamQuestionReview[] = exam.questions.map((question) => {
    const validIds = new Set(question.choices.map((c) => c.id));
    const expected = normalizeSelection(question.correctChoiceIds).filter((id) => validIds.has(id));
    const actual = normalizeSelection(answers[question.id]).filter((id) => validIds.has(id));
    const answered = actual.length > 0;
    const isCorrect =
      answered &&
      expected.length > 0 &&
      actual.length === expected.length &&
      expected.every((id, index) => id === actual[index]);

    return {
      questionId: question.id,
      questionText: question.text,
      type: question.type,
      choices: question.choices,
      selectedChoiceIds: actual,
      correctChoiceIds: expected,
      isCorrect,
      answered,
    };
  });

  const total = exam.questions.length;
  const correctCount = results.filter((r) => r.isCorrect).length;
  const incorrectCount = total - correctCount;
  const percentage = total > 0 ? Math.round((correctCount / total) * 100) : 0;

  return {
    examId: exam.id,
    title: exam.title,
    score: correctCount,
    total,
    correctCount,
    incorrectCount,
    percentage,
    results,
  };
}

export function getExamAdminAllowlist(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const list = new Set<string>();
  const primary = env.PRIMARY_ADMIN_UID?.trim();
  if (primary) list.add(primary);
  const extra = env.EXAM_ADMIN_UIDS || '';
  for (const raw of extra.split(',')) {
    const uid = raw.trim();
    if (uid) list.add(uid);
  }
  return list;
}

export function isAdminByClaimsOrAllowlist(
  uid: string,
  claims: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (claims.role === 'primary_admin' || claims.isAdmin === true) return true;
  return getExamAdminAllowlist(env).has(uid);
}

export function stripAnswerKeyForStudent(exam: ExamDocument) {
  return {
    id: exam.id,
    title: exam.title,
    linkedFolderId: exam.linkedFolderId,
    linkedFolderName: exam.linkedFolderName,
    questions: exam.questions.map((q) => ({
      id: q.id,
      type: q.type,
      text: q.text,
      choices: q.choices.map((c) => ({ id: c.id, text: c.text })),
    })),
    // The original page corrects itself in the browser, so it needs the answers.
    ...(exam.settings?.page ? { page: exam.settings.page, pageQuestions: exam.questions } : {}),
  };
}
