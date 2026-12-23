import type { ExamQuestion } from './types.ts';
import { TRUE_FALSE_TEXT, findQuestionList, questionText, rawIndexOf, type RawQuestion } from '../parsers/scriptQuestions.ts';

/** Larger pages (usually embedded pictures) do not fit in one save request. */
export const MAX_EXAM_PAGE_CHARS = 1_500_000;

// The frame is isolated from the site, so storage is unavailable there; pages that use it get a temporary one.
const PAGE_START = `<script>
['localStorage', 'sessionStorage'].forEach(function (name) {
  try { window[name].length; } catch (e) {
    var data = {};
    Object.defineProperty(window, name, { value: {
      getItem: function (k) { return k in data ? data[k] : null; },
      setItem: function (k, v) { data[k] = String(v); },
      removeItem: function (k) { delete data[k]; },
      clear: function () { data = {}; }
    } });
  }
});
window.print = function () {};
['contextmenu', 'copy', 'cut', 'dragstart'].forEach(function (type) {
  document.addEventListener(type, function (e) {
    if (!e.target.closest || !e.target.closest('input, textarea')) e.preventDefault();
  }, true);
});
document.addEventListener('keydown', function (e) {
  if ((e.ctrlKey || e.metaKey) && /^Key[SPU]$/.test(e.code)) e.preventDefault();
}, true);
</script>
<style>
@media print { html { display: none !important; } }
body { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
input, textarea { -webkit-user-select: text; user-select: text; }
[onclick*="print("], a[download] { display: none !important; }
</style>`;

/**
 * The uploaded page exactly as it was made, with the questions and correct answers as they are in the
 * dashboard, and without ways to save or print it. Null when the page's question list cannot be found.
 */
export function buildExamPage(html: string, questions: ExamQuestion[]): string | null {
  const list = findQuestionList(html);
  if (!list) return null;

  const first = list.items[0] as Record<string, unknown>;
  const texts = Object.keys(first).filter((key) => typeof first[key] === 'string');
  let category = first.category;

  const items = questions.map((q) => {
    const raw = list.items[rawIndexOf(q.id)] as RawQuestion | undefined;
    const answers = q.choices.flatMap((c, idx) => (q.correctChoiceIds.includes(c.id) ? [idx] : []));
    const answer = answers.length > 1 ? answers : (answers[0] ?? -1);
    let options = q.choices.map((c) => c.text);
    if (!raw) {
      const blank = Object.fromEntries(texts.map((key) => [key, '']));
      return { ...blank, ...(category ? { category } : {}), question: q.text, options, answer };
    }

    category = raw.category;
    // The dashboard stores every true/false question as صح / غلط; the page keeps its own words.
    if (q.type === 'true_false' && raw.options.length === 2 && raw.options.every((o) => TRUE_FALSE_TEXT.test(String(o).trim()))) {
      options = raw.options.map(String);
    }
    if (q.text.trim() === questionText(raw)) return { ...raw, options, answer };
    return { ...raw, assertion: undefined, reason: undefined, question: q.text, options, answer };
  });

  const json = JSON.stringify(items).replace(/</g, '\\u003c');
  const page = html.slice(0, list.start) + json + html.slice(list.end);
  const head = /<head[^>]*>/i.exec(page) ?? /<html[^>]*>/i.exec(page) ?? /<!doctype[^>]*>/i.exec(page);
  const at = head ? head.index + head[0].length : 0;
  return page.slice(0, at) + PAGE_START + page.slice(at);
}
