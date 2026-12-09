import type { ExamChoice, ExamParseResult, ExamQuestion, ExamQuestionType } from '../domain/types.ts';

const QUESTION_START_RE = /^(?:(?:س|سؤال|Q|Question)\s*\d+\s*[:.)\-]?|\d+\s*[.)\-:])\s*(.+)$/i;
const CHOICE_START_RE = /^(?:[أابجدهوزحط]|أ|إ|آ|[a-hA-H])\s*[.)\-:]\s*(.+)$|^[\-*•▪]\s+(.+)$/;
const ANSWER_LINE_RE = /^(?:الإجابة(?:\s+الصحيحة)?|الجواب|الحل|الاجابة|Answer|Ans|Correct)\s*[:\-]\s*(.+)$/i;
const CORRECT_MARKER_RE = /(?:✓|✔|✅|\(صح\)|\(صحيح\)|\[correct\]|\*)$/i;

function makeId(prefix: string, idx: number): string {
  return `${prefix}_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
}

function cleanChoiceMarker(raw: string): { text: string; isCorrect: boolean } {
  const trimmed = raw.trim();
  const hasEndMarker = CORRECT_MARKER_RE.test(trimmed);
  const hasStartStar = /^\*\s*/.test(trimmed);
  const text = trimmed
    .replace(CORRECT_MARKER_RE, '')
    .replace(/^\*\s*/, '')
    .trim();
  return { text, isCorrect: hasEndMarker || hasStartStar };
}

function matchAnswerTokenToChoiceIndex(token: string, choices: ExamChoice[]): number {
  const clean = token.trim().toLowerCase();
  const arabicMap: Record<string, number> = { أ: 0, ا: 0, ب: 1, ج: 2, د: 3, ه: 4, و: 5 };
  if (clean in arabicMap && arabicMap[clean] < choices.length) return arabicMap[clean];
  if (/^[a-h]$/.test(clean)) {
    const idx = clean.charCodeAt(0) - 97;
    if (idx < choices.length) return idx;
  }
  const num = Number(clean);
  if (Number.isInteger(num) && num >= 1 && num <= choices.length) return num - 1;
  return choices.findIndex((c) => c.text.trim().toLowerCase() === clean);
}

function finalizeQuestion(
  qIdx: number,
  text: string,
  rawChoices: Array<{ text: string; isCorrect: boolean }>,
  answerHint: string
): ExamQuestion {
  const choices: ExamChoice[] = rawChoices.map((c, cIdx) => ({
    id: makeId(`c${qIdx}`, cIdx),
    text: c.text,
  }));

  const correctSet = new Set<string>();
  rawChoices.forEach((c, cIdx) => {
    if (c.isCorrect) correctSet.add(choices[cIdx].id);
  });

  if (answerHint) {
    for (const part of answerHint.split(/[,،/&]+/)) {
      const matchedIdx = matchAnswerTokenToChoiceIndex(part, choices);
      if (matchedIdx >= 0) {
        correctSet.add(choices[matchedIdx].id);
      }
    }
  }

  let finalChoices = choices;
  const isTfText =
    finalChoices.length === 2 &&
    finalChoices.every((c) => /^(?:صح|خطأ|صواب|غلط|true|false)$/i.test(c.text.trim()));

  if (finalChoices.length === 0 && /(?:صح\s*[/أو]\s*(?:خطأ|غلط)|true\s*[/or]\s*false)/i.test(text)) {
    finalChoices = [
      { id: makeId(`c${qIdx}`, 0), text: 'صح' },
      { id: makeId(`c${qIdx}`, 1), text: 'غلط' },
    ];
    if (/^(?:صح|صواب|true|t)$/i.test(answerHint.trim())) correctSet.add(finalChoices[0].id);
    if (/^(?:خطأ|غلط|false|f)$/i.test(answerHint.trim())) correctSet.add(finalChoices[1].id);
  }

  const isTrueFalse =
    isTfText || (finalChoices.length === 2 && /^(?:صح|true)$/i.test(finalChoices[0].text.trim()));

  if (isTrueFalse && finalChoices.length === 2) {
    finalChoices = [
      { id: finalChoices[0].id, text: 'صح' },
      { id: finalChoices[1].id, text: 'غلط' },
    ];
  }

  const type: ExamQuestionType = isTrueFalse
    ? 'true_false'
    : correctSet.size > 1
      ? 'multiple_choice'
      : 'single_choice';

  const reasons: string[] = [];
  if (finalChoices.length < 2) reasons.push('عدد الاختيارات أقل من 2');
  if (correctSet.size === 0) reasons.push('لم يتم تحديد الإجابة الصحيحة');

  return {
    id: makeId('q', qIdx),
    type,
    text: text.trim(),
    choices: finalChoices,
    correctChoiceIds: Array.from(correctSet),
    needsReview: reasons.length > 0,
    reviewReason: reasons.length > 0 ? reasons.join(' — ') : undefined,
  };
}

export function parseQuestionsFromText(rawText: string): ExamParseResult {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const questions: ExamQuestion[] = [];
  const warnings: string[] = [];
  let currentText = '';
  let currentChoices: Array<{ text: string; isCorrect: boolean }> = [];
  let currentAnswer = '';

  const flush = () => {
    if (!currentText) return;
    questions.push(finalizeQuestion(questions.length, currentText, currentChoices, currentAnswer));
    currentText = '';
    currentChoices = [];
    currentAnswer = '';
  };

  for (const line of lines) {
    const ansMatch = line.match(ANSWER_LINE_RE);
    if (ansMatch && currentText) {
      currentAnswer = ansMatch[1].trim();
      continue;
    }

    const qMatch = line.match(QUESTION_START_RE);
    if (qMatch) {
      flush();
      currentText = qMatch[1].trim();
      continue;
    }

    const cMatch = line.match(CHOICE_START_RE);
    if (cMatch && currentText) {
      currentChoices.push(cleanChoiceMarker(cMatch[1] || cMatch[2] || ''));
      continue;
    }

    if (!currentText) {
      currentText = line;
    } else if (currentChoices.length === 0) {
      currentText += ` ${line}`;
    } else {
      const last = currentChoices[currentChoices.length - 1];
      last.text = `${last.text} ${line}`.trim();
    }
  }
  flush();

  if (questions.length === 0) {
    warnings.push('لم يتم التعرف على أسئلة مهيكلة تلقائياً — يرجى إضافة الأسئلة أو مراجعتها يدوياً.');
  } else {
    const reviewCount = questions.filter((q) => q.needsReview).length;
    if (reviewCount > 0) {
      warnings.push(`يوجد ${reviewCount} سؤال يحتاج مراجعة يدوية (اختيارات ناقصة أو بدون إجابة محددة).`);
    }
  }

  return { questions, warnings };
}
