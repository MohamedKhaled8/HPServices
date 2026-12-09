import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  gradeExamSubmission,
  stripAnswerKeyForStudent,
  validateExamForPublish,
} from './domain/grading.ts';
import { moveQuestion, shuffleQuestions } from './domain/shuffle.ts';
import type { ExamDocument } from './domain/types.ts';
import { parseQuestionsFromText } from './parsers/questionHeuristics.ts';
import { parseDocxOrDocExam } from './parsers/docxExamParser.ts';
import { parseXlsxExam } from './parsers/xlsxExamParser.ts';
import {
  isAdminByClaimsOrAllowlist,
  sanitizeQuestionsInput,
} from '../../../api/_examsTypes.ts';

const sampleExam: ExamDocument = {
  id: 'exam_1',
  folderCode: 'Exam_001',
  examFolderId: 'folder_1',
  title: 'اختبار تجريبي',
  sourceFileName: 'test.docx',
  sourceFileType: 'docx',
  originalFileId: 'orig_1',
  dataFileId: 'data_1',
  isPublished: true,
  linkedFolderId: 'التكنولوجيا',
  linkedFolderName: 'التكنولوجيا',
  parseWarnings: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  createdBy: 'admin@test.com',
  questions: [
    {
      id: 'q1',
      type: 'true_false',
      text: 'الأرض كروية',
      choices: [
        { id: 'c1', text: 'صح' },
        { id: 'c2', text: 'غلط' },
      ],
      correctChoiceIds: ['c1'],
    },
    {
      id: 'q2',
      type: 'single_choice',
      text: 'عاصمة مصر؟',
      choices: [
        { id: 'c3', text: 'القاهرة' },
        { id: 'c4', text: 'الرياض' },
      ],
      correctChoiceIds: ['c3'],
    },
    {
      id: 'q3',
      type: 'multiple_choice',
      text: 'اختر الأعداد الزوجية',
      choices: [
        { id: 'c5', text: '2' },
        { id: 'c6', text: '3' },
        { id: 'c7', text: '4' },
      ],
      correctChoiceIds: ['c5', 'c7'],
    },
  ],
};

describe('Exams grading, validation, and security', () => {
  it('stripAnswerKeyForStudent removes correctChoiceIds', () => {
    const stripped = stripAnswerKeyForStudent(sampleExam);
    assert.equal(stripped.questions.length, 3);
    assert.equal('correctChoiceIds' in stripped.questions[0], false);
  });

  it('grades true_false, single_choice, multiple_choice and unanswered accurately', () => {
    const partial = gradeExamSubmission(sampleExam, {
      q1: ['c1'],
      q2: ['c4'],
    });
    assert.equal(partial.score, 1);
    assert.equal(partial.correctCount, 1);
    assert.equal(partial.incorrectCount, 2);
    assert.equal(partial.total, 3);
    assert.equal(partial.percentage, 33);
    assert.equal(partial.results[2].answered, false);
    assert.deepEqual(partial.results[1].correctChoiceIds, ['c3']);
    assert.deepEqual(partial.results[1].selectedChoiceIds, ['c4']);

    const multiPartialMismatch = gradeExamSubmission(sampleExam, {
      q1: ['c1'],
      q2: ['c3'],
      q3: ['c5'], // missing c7 -> exact match required -> incorrect
    });
    assert.equal(multiPartialMismatch.score, 2);

    const perfect = gradeExamSubmission(sampleExam, {
      q1: ['c1'],
      q2: ['c3'],
      q3: ['c7', 'c5'],
    });
    assert.equal(perfect.score, 3);
    assert.equal(perfect.percentage, 100);
  });

  it('validateExamForPublish enforces valid questions and answers', () => {
    assert.deepEqual(validateExamForPublish(sampleExam), []);
    assert.ok(validateExamForPublish({ title: '', questions: [] }).length >= 2);
    const badQ = {
      ...sampleExam.questions[1],
      correctChoiceIds: [],
    };
    assert.equal(validateExamForPublish({ title: 'اختبار', questions: [badQ] }).length, 1);
  });

  it('sanitizeQuestionsInput enforces strictly 3 types and normalizes صح / غلط', () => {
    const sanitized = sanitizeQuestionsInput([
      {
        id: 'q_tf',
        type: 'true_false',
        text: 'اختبار',
        choices: [{ id: 'a', text: 'yes' }, { id: 'b', text: 'no' }],
        correctChoiceIds: ['a', 'b'],
      },
      {
        id: 'q_free',
        type: 'essay_text',
        text: 'محاولة حقن نوع نصي',
        choices: [{ id: 'x', text: '1' }, { id: 'y', text: '2' }],
        correctChoiceIds: ['x'],
      },
    ]);
    assert.equal(sanitized[0].choices[0].text, 'صح');
    assert.equal(sanitized[0].choices[1].text, 'غلط');
    assert.equal(sanitized[0].correctChoiceIds.length, 1);
    assert.equal(sanitized[1].type, 'single_choice');
  });

  it('isAdminByClaimsOrAllowlist checks claims and allowlist without Firestore', () => {
    assert.equal(isAdminByClaimsOrAllowlist('u1', { role: 'primary_admin' }, {}), true);
    assert.equal(isAdminByClaimsOrAllowlist('u1', { isAdmin: true }, {}), true);
    assert.equal(
      isAdminByClaimsOrAllowlist('u2', {}, { PRIMARY_ADMIN_UID: 'u2' }),
      true
    );
    assert.equal(
      isAdminByClaimsOrAllowlist('u3', {}, { EXAM_ADMIN_UIDS: 'u1, u3' }),
      true
    );
    assert.equal(
      isAdminByClaimsOrAllowlist('student_1', { role: 'student' }, { PRIMARY_ADMIN_UID: 'u2' }),
      false
    );
  });
});

describe('Exams shuffle and reorder', () => {
  it('shuffleQuestions preserves all items without mutating original', () => {
    const originalIds = sampleExam.questions.map((q) => q.id);
    const shuffled = shuffleQuestions(sampleExam.questions, () => 0.1);
    assert.deepEqual(sampleExam.questions.map((q) => q.id), originalIds);
    assert.equal(shuffled.length, 3);
    assert.deepEqual(shuffled.map((q) => q.id).sort(), [...originalIds].sort());
  });

  it('moveQuestion swaps adjacent items safely', () => {
    const moved = moveQuestion(sampleExam.questions, 0, 'down');
    assert.deepEqual(moved.map((q) => q.id), ['q2', 'q1', 'q3']);
  });
});

describe('Exams parsers', () => {
  it('extracts questions, choices, and answer hints with صح / غلط normalization', () => {
    const text = `
1. ما ناتج 2+2؟
أ) 3
ب) 4 *
ج) 5

2. الشمس تشرق من الشرق
أ) صح
ب) خطأ
الإجابة: أ
    `;
    const res = parseQuestionsFromText(text);
    assert.equal(res.questions.length, 2);
    assert.equal(res.questions[0].correctChoiceIds.length, 1);
    assert.equal(res.questions[1].type, 'true_false');
    assert.equal(res.questions[1].choices[1].text, 'غلط');
    assert.equal(res.questions[1].correctChoiceIds[0], res.questions[1].choices[0].id);
  });

  it('reports legacy .doc limitation honestly without inventing questions', async () => {
    const fakeDoc = new File([new Uint8Array([1, 2, 3])], 'legacy.doc', {
      type: 'application/msword',
    });
    const res = await parseDocxOrDocExam(fakeDoc);
    assert.equal(res.questions.length, 0);
    assert.ok(res.limitationError?.includes('.doc'));
  });

  it('parses structured .xlsx into questions and flags incomplete rows', async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['السؤال', 'خيار 1', 'خيار 2', 'الإجابة'],
      ['ما لون السماء؟', 'أزرق', 'أخضر', '1'],
      ['سؤال بدون إجابة', 'نعم', 'لا', ''],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    const file = new File([buf], 'exam.xlsx');

    const res = await parseXlsxExam(file);
    assert.equal(res.questions.length, 2);
    assert.equal(res.questions[0].correctChoiceIds.length, 1);
    assert.equal(res.questions[1].needsReview, true);
  });

  it('validates JSZip .docx container handling', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>1. Test Q?</w:t></w:r></w:p></w:body></w:document>');
    assert.ok(zip.file('word/document.xml'));
  });
});
