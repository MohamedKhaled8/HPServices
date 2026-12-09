import type { ExamQuestion } from './types.ts';

/**
 * Fisher-Yates shuffle returning a new array without mutating input.
 */
export function shuffleQuestions(
  questions: ExamQuestion[],
  rng: () => number = Math.random
): ExamQuestion[] {
  const copy = [...questions];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function moveQuestion(
  questions: ExamQuestion[],
  index: number,
  direction: 'up' | 'down'
): ExamQuestion[] {
  const targetIndex = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || index >= questions.length || targetIndex < 0 || targetIndex >= questions.length) {
    return questions;
  }
  const copy = [...questions];
  [copy[index], copy[targetIndex]] = [copy[targetIndex], copy[index]];
  return copy;
}
