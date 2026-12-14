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

function toQuestion(raw: unknown, qIdx: number): ExamQuestion | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.question !== 'string' || !Array.isArray(item.options)) return null;

  const choices = item.options.map((option, cIdx) => ({
    id: makeId(`sc${qIdx}`, cIdx),
    text: String(option).trim(),
  }));
  // `answer` is the zero-based index of the correct option (or a list of them).
  const correctChoiceIds = [item.answer].flat()
    .map((answer) => (typeof answer === 'number' ? choices[answer]?.id : undefined))
    .filter((id): id is string => Boolean(id));

  let text = item.question.trim();
  if (item.assertion && item.reason) {
    text += `\nالمقولة (الحكم): ${item.assertion}\nالعلة (التعليل): ${item.reason}`;
  }

  const isTf = choices.length === 2 && choices.every((c) => /^(?:صح|صواب|خطأ|غلط|true|false)$/i.test(c.text));
  const needsReview = choices.length < 2 || correctChoiceIds.length === 0;

  return {
    id: makeId('sq', qIdx),
    type: isTf ? 'true_false' : correctChoiceIds.length > 1 ? 'multiple_choice' : 'single_choice',
    text,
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
export function extractScriptQuestions(scripts: string[]): ExamQuestion[] {
  for (const script of scripts) {
    for (const match of script.matchAll(/\bquestions\s*[=:]\s*(?=\[)/gi)) {
      const literal = sliceArray(script, match.index + match[0].length);
      if (!literal) continue;
      try {
        const questions = (JSON.parse(literal) as unknown[])
          .map(toQuestion)
          .filter((q): q is ExamQuestion => q !== null);
        if (questions.length > 0) return questions;
      } catch {
        // Not a JSON array; keep looking.
      }
    }
  }
  return [];
}
