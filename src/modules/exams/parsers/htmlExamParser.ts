import type { ExamChoice, ExamParseResult, ExamQuestion } from '../domain/types.ts';
import { parseQuestionsFromText } from './questionHeuristics.ts';
import { MAX_EXAM_PAGE_CHARS, buildExamPage } from '../domain/examPage.ts';
import { extractScriptQuestions } from './scriptQuestions.ts';

function makeId(prefix: string, idx: number): string {
  return `${prefix}_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
}

function stripNonContentNodes(doc: Document): void {
  doc.querySelectorAll('script, style, noscript, template, svg, link, meta').forEach((el) => {
    el.remove();
  });
}

function extractReadableText(root: Element | null): string {
  if (!root) return '';
  const blockTags = new Set([
    'P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR', 'BR', 'SECTION', 'ARTICLE', 'LEGEND', 'LABEL',
  ]);
  const lines: string[] = [];
  let buffer = '';

  const flush = () => {
    const clean = buffer.replace(/\s+/g, ' ').trim();
    if (clean) lines.push(clean);
    buffer = '';
  };

  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      buffer += ` ${node.textContent || ''}`;
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const isBlock = blockTags.has(el.tagName);
    if (isBlock) flush();
    Array.from(el.childNodes).forEach(walk);
    if (isBlock) flush();
  };

  walk(root);
  flush();
  return lines.join('\n');
}

function extractStructuredHtmlQuestions(doc: Document): ExamQuestion[] {
  const blocks = Array.from(
    doc.querySelectorAll('.question, [data-question], fieldset, .quiz-question, .exam-question')
  );
  if (blocks.length === 0) return [];

  const questions: ExamQuestion[] = [];
  blocks.forEach((block, qIdx) => {
    const heading =
      block.querySelector('h1,h2,h3,h4,legend,.question-text,.q-title,p')?.textContent?.trim() || '';
    const choiceEls = Array.from(
      block.querySelectorAll('li, label, .choice, .option, [data-choice]')
    );
    const choices: ExamChoice[] = [];
    const correctChoiceIds: string[] = [];

    choiceEls.forEach((el, cIdx) => {
      const text = el.textContent?.replace(/\s+/g, ' ').trim() || '';
      if (!text || text === heading) return;
      const cid = makeId(`hc${qIdx}`, cIdx);
      choices.push({ id: cid, text });

      const input = el.querySelector('input') || (el.previousElementSibling as HTMLInputElement | null);
      const isMarkedCorrect =
        (el.hasAttribute('data-correct') && el.getAttribute('data-correct') !== 'false') ||
        el.classList.contains('correct') ||
        Boolean(input && (input.checked || input.getAttribute('data-correct') === 'true'));

      if (isMarkedCorrect) correctChoiceIds.push(cid);
    });

    if (!heading && choices.length === 0) return;

    const isTf =
      choices.length === 2 &&
      choices.every((c) => /^(?:صح|خطأ|غلط|true|false)$/i.test(c.text.trim()));
    const type = isTf
      ? 'true_false'
      : correctChoiceIds.length > 1
        ? 'multiple_choice'
        : 'single_choice';

    const needsReview = choices.length < 2 || correctChoiceIds.length === 0;
    questions.push({
      id: makeId('hq', qIdx),
      type,
      text: heading || `سؤال ${qIdx + 1}`,
      choices,
      correctChoiceIds,
      needsReview,
      reviewReason: needsReview ? 'يرجى التحقق من الاختيارات والإجابة الصحيحة' : undefined,
    });
  });

  return questions;
}

export async function parseHtmlExam(file: File): Promise<ExamParseResult> {
  const html = await file.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const scripts = Array.from(doc.querySelectorAll('script'), (el) => el.textContent || '');
  stripNonContentNodes(doc);

  const fromScript = extractScriptQuestions(scripts);
  const structured = fromScript.length > 0 ? fromScript : extractStructuredHtmlQuestions(doc);
  if (structured.length > 0) {
    const reviewCount = structured.filter((q) => q.needsReview).length;
    const warnings =
      reviewCount > 0
        ? [`تم استخراج ${structured.length} سؤال من HTML، ويوجد ${reviewCount} يحتاج مراجعة.`]
        : [];
    if (buildExamPage(html, structured) === null) return { questions: structured, warnings };
    if (html.length <= MAX_EXAM_PAGE_CHARS) return { questions: structured, warnings, page: html };
    return {
      questions: structured,
      warnings: [...warnings, 'الملف حجمه كبير، فهيظهر بشكل الموقع العادي بدل شكله الأصلي.'],
    };
  }

  const text = extractReadableText(doc.body);
  return parseQuestionsFromText(text);
}
