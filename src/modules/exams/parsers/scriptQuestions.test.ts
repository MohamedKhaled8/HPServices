import test from 'node:test';
import assert from 'node:assert/strict';
import { extractScriptQuestions } from './scriptQuestions.ts';

const script = `
const questions = [
  {"category": "أولاً", "question": "حدّ الوجه [تقريباً]؟", "options": ["أ ]; \\" قوس", "ب"], "answer": 1},
  {"question": "مسح الأذنين سنة.", "options": ["صواب", "خطأ"], "answer": 0},
  {"question": "بدون إجابة", "options": ["x", "y"]},
  {"question": "المقولة والعلة", "assertion": "حكم", "reason": "علة", "options": ["x", "y"], "answer": 0}
];
const letters = ['أ', 'ب'];
function renderQuestions() { container.innerHTML = ''; }
`;

test('reads questions that a script renders at runtime', () => {
  const questions = extractScriptQuestions([script]);
  assert.equal(questions.length, 4);

  const [mcq, tf, unanswered, reasoned] = questions;
  assert.equal(mcq.text, 'حدّ الوجه [تقريباً]؟');
  assert.equal(mcq.type, 'single_choice');
  assert.equal(mcq.choices[0].text, 'أ ]; " قوس');
  assert.deepEqual(mcq.correctChoiceIds, [mcq.choices[1].id]);
  assert.equal(mcq.needsReview, false);

  assert.equal(tf.type, 'true_false');
  assert.deepEqual(tf.correctChoiceIds, [tf.choices[0].id]);

  assert.deepEqual(unanswered.correctChoiceIds, []);
  assert.equal(unanswered.needsReview, true);

  assert.equal(reasoned.text, 'المقولة والعلة\nالمقولة (الحكم): حكم\nالعلة (التعليل): علة');
});

test('ignores scripts without a readable question list', () => {
  assert.deepEqual(extractScriptQuestions(['const questions = [{question: broken', 'let a = [1, 2];']), []);
});
