import type { ExamQuestion } from '../domain/types.ts';

function makeId(prefix: string, idx: number): string {
  return `${prefix}_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Returns the source of the array literal opening at `start`, skipping brackets inside strings. */
function sliceArray(source: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

export const TRUE_FALSE_TEXT = /^(?:صح|صواب|خطأ|غلط|true|false)$/i;

export interface RawQuestion extends Record<string, unknown> {
  question: string;
  options: unknown[];
}

function isRawQuestion(raw: unknown): raw is RawQuestion {
  const item = raw as RawQuestion | null;
  return typeof item?.question === 'string' && Array.isArray(item.options);
}

export function questionText(item: RawQuestion): string {
  const text = item.question.trim();
  if (!item.assertion || !item.reason) return text;
  return `${text}\nالمقولة (الحكم): ${item.assertion}\nالعلة (التعليل): ${item.reason}`;
}

/** Position in the file's own list of a question read from it; -1 for one added in the dashboard. */
export function rawIndexOf(questionId: string): number {
  return Number(/^sq_[a-z0-9]+_(\d+)_/.exec(questionId)?.[1] ?? -1);
}

function toQuestion(item: unknown, qIdx: number): ExamQuestion | null {
  if (!isRawQuestion(item)) return null;

  const choices = item.options.map((option, cIdx) => ({
    id: makeId(`sc${qIdx}`, cIdx),
    text: String(option).trim(),
  }));
  // `answer` is the zero-based index of the correct option (or a list of them).
  const correctChoiceIds = [item.answer].flat()
    .map((answer) => (typeof answer === 'number' ? choices[answer]?.id : undefined))
    .filter((id): id is string => Boolean(id));

  const isTf = choices.length === 2 && choices.every((c) => TRUE_FALSE_TEXT.test(c.text));
  const needsReview = choices.length < 2 || correctChoiceIds.length === 0;

  return {
    id: makeId('sq', qIdx),
    type: isTf ? 'true_false' : correctChoiceIds.length > 1 ? 'multiple_choice' : 'single_choice',
    text: questionText(item),
    choices,
    correctChoiceIds,
    needsReview,
    reviewReason: needsReview ? 'يرجى التحقق من الاختيارات والإجابة الصحيحة' : undefined,
  };
}

/**
 * Interactive exam pages keep their questions in a script (`const questions = [...]`) and
 * build the DOM when opened. The array is read as JSON; the file's code is never executed.
 */
export function findQuestionList(source: string): { start: number; end: number; items: unknown[] } | null {
  for (const match of source.matchAll(/\bquestions\s*[=:]\s*(?=\[)/gi)) {
    const start = match.index + match[0].length;
    const literal = sliceArray(source, start);
    if (!literal) continue;
    try {
      const items = JSON.parse(literal) as unknown[];
      if (items.some(isRawQuestion)) return { start, end: start + literal.length, items };
    } catch {
      // Not a JSON array; keep looking.
    }
  }
  return null;
}

export function extractScriptQuestions(scripts: string[]): ExamQuestion[] {
  for (const script of scripts) {
    const list = findQuestionList(script);
    if (list) return list.items.map(toQuestion).filter((q): q is ExamQuestion => q !== null);
  }
  return [];
}
