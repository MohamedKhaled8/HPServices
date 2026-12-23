import type {
  ExamDocument,
  ExamQuestion,
  ExamQuestionGrade,
  ExamSubmissionResult,
  StudentExamPayload,
} from './types.ts';

function normalizeSelection(ids: string[] | undefined): string[] {
  if (!Array.isArray(ids)) return [];
  return Array.from(new Set(ids.map((id) => String(id).trim()).filter(Boolean))).sort();
}

export function isQuestionCorrect(
  question: Pick<ExamQuestion, 'correctChoiceIds'>,
  selectedIds: string[] | undefined
): boolean {
  const expected = normalizeSelection(question.correctChoiceIds);
  const actual = normalizeSelection(selectedIds);
  if (expected.length === 0 || actual.length !== expected.length) {
    return false;
  }
  return expected.every((id, index) => id === actual[index]);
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
    const validChoices = q.choices.filter((c) => c.text.trim().length > 0);
    if (validChoices.length < 2) {
      errors.push(`السؤال ${num} يحتاج اختيارين غير فارغين على الأقل.`);
    }
    const validIds = new Set(validChoices.map((c) => c.id));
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
): ExamSubmissionResult {
  const results: ExamQuestionGrade[] = exam.questions.map((question) => {
    const validIds = new Set(question.choices.map((c) => c.id));
    const expected = normalizeSelection(question.correctChoiceIds).filter((id) => validIds.has(id));
    const selected = normalizeSelection(answers[question.id]).filter((id) => validIds.has(id));
    const answered = selected.length > 0;
    const isCorrect =
      answered &&
      expected.length > 0 &&
      selected.length === expected.length &&
      expected.every((id, index) => id === selected[index]);

    return {
      questionId: question.id,
      questionText: question.text,
      type: question.type,
      choices: question.choices,
      selectedChoiceIds: selected,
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

export function stripAnswerKeyForStudent(exam: ExamDocument): StudentExamPayload {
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
  };
}
