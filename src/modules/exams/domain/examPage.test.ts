import test from 'node:test';
import assert from 'node:assert/strict';
import { extractScriptQuestions, findQuestionList } from '../parsers/scriptQuestions.ts';
import { sanitizeQuestionsInput, stripAnswerKeyForStudent, validateExamForPublish as validateOnServer, type ExamDocument } from '../../../../api/_examsTypes.ts';
import { validateExamForPublish } from './grading.ts';
import { buildExamPage, readExamPageAnswers } from './examPage.ts';

const list = `[{"category": "أولاً", "question": "س1", "options": ["أ", "ب"], "answer": 0, "explanation": "شرح </b>"}, {"category": "ثانياً", "question": "س2", "options": ["صواب", "خطأ"], "answer": 1, "explanation": "ش2"}]`;
const before = '<!DOCTYPE html><html><head><style>body{color:red}</style></head><body><h1>عنوان</h1><input id="studentName"><script>const questions = ';
const after = ';\nrender();</script></body></html>';
const html = before + list + after;
const read = (page: string | null) => findQuestionList(page!.replace('window.__examQuestions(', ''))!.items as any[];
const fromFile = () => sanitizeQuestionsInput(extractScriptQuestions([`const questions = ${list};`]));

test('keeps everything in the page, also after the server saved its questions', () => {
  const page = buildExamPage(html, fromFile())!;
  assert.deepEqual(read(page), JSON.parse(list));
  assert.ok(page.includes('<style>body{color:red}</style></head><body><h1>عنوان</h1><input id="studentName">'));
  assert.ok(page.endsWith(after));
  assert.ok(!page.includes('شرح </b>'), 'text cannot close the script');
});

test('uses the answers, texts, order and new questions of the dashboard', () => {
  const [one, two] = fromFile();
  one.correctChoiceIds = [one.choices[1].id];
  one.text = 'س1 معدل';
  const added = { ...one, id: 'q_abc_xyz', text: 'جديد', correctChoiceIds: [] };
  const items = read(buildExamPage(html, [two, added, one]));
  assert.deepEqual(items.map((i) => [i.question, i.answer, i.category]), [['س2', 1, 'ثانياً'], ['جديد', -1, 'ثانياً'], ['س1 معدل', 1, 'أولاً']]);
  assert.equal(items[1].explanation, '');
});

test('reads the chosen options only from a well-formed message', () => {
  const [one, two] = fromFile();
  assert.deepEqual(readExamPageAnswers({ examAnswers: { 0: [1], 1: [7, 'x'] } }, [one, two]), { [one.id]: [one.choices[1].id], [two.id]: [] });
  assert.equal(readExamPageAnswers({ examAnswers: null }, [one]), null);
  assert.equal(readExamPageAnswers('hello', [one]), null);
});

test('a page the site cannot read is shown as it is, and can be published without questions', () => {
  const other = '<!DOCTYPE html><html><head><title>x</title></head><body><button>ابدأ</button><script>run()</script></body></html>';
  const page = buildExamPage(other, []);
  assert.ok(page.startsWith('<!DOCTYPE html><html><head>'));
  assert.ok(page.endsWith('<title>x</title></head><body><button>ابدأ</button><script>run()</script></body></html>'));
  const settings = { page: other, pageOnly: true };
  for (const validate of [validateExamForPublish, validateOnServer]) {
    assert.deepEqual(validate({ title: 'ت', questions: [], settings }), []);
    assert.equal(validate({ title: 'ت', questions: [], settings: { page: other } }).length, 1);
    assert.equal(validate({ title: '', questions: [], settings }).length, 1);
  }
});

test('only an exam with its own page gives the browser the answers', () => {
  const exam = { id: 'e', title: 't', questions: fromFile(), settings: {} } as unknown as ExamDocument;
  assert.ok(!JSON.stringify(stripAnswerKeyForStudent(exam)).includes('correctChoiceIds'));
  assert.equal(stripAnswerKeyForStudent({ ...exam, settings: { page: html } }).page, html);
});
