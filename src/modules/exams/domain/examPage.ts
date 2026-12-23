import type { ExamQuestion } from './types.ts';
import { TRUE_FALSE_TEXT, findQuestionList, questionText, rawIndexOf, type RawQuestion } from '../parsers/scriptQuestions.ts';
import { writeMarkupQuestions } from '../parsers/markupQuestions.ts';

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

// Pages correct themselves in their own ways, but all of them look at every question's answer to do it.
// Once a student's click has led to that, the chosen options are handed to the site.
window.__examQuestions = function (list) {
  var touched = false, changed = false, looked = {}, waiting = false;
  function clean(text) { return String(text).replace(/\\s+/g, ' ').trim(); }
  function plain(html) { var t = document.createElement('template'); t.innerHTML = html; return clean(t.content.textContent); }
  function chosen() {
    var groups = {}, result = {}, found = 0;
    document.querySelectorAll('input[type="radio"], input[type="checkbox"]').forEach(function (el) {
      if (el.name) (groups['$' + el.name] = groups['$' + el.name] || []).push(el);
    });
    Object.keys(groups).forEach(function (name) {
      var inputs = groups[name], index = -1;
      for (var el = inputs[0].parentElement; el && index < 0; el = el.parentElement) {
        var text = clean(el.textContent), matches = [];
        list.forEach(function (q, i) { if (text.indexOf(plain(q.question)) >= 0) matches.push(i); });
        if (matches.length > 1) return;
        if (matches.length === 1) index = matches[0];
      }
      if (index < 0 || index in result || inputs.length !== list[index].options.length) return;
      var options = list[index].options.map(plain);
      result[index] = [];
      inputs.forEach(function (input, position) {
        if (!input.checked) return;
        var label = input.labels && input.labels[0] ? clean(input.labels[0].textContent) : '';
        var same = options.filter(function (o) { return o && label.slice(-o.length) === o; }).sort(function (a, b) { return b.length - a.length; })[0];
        result[index].push(same ? options.indexOf(same) : position);
      });
      found++;
    });
    return found === list.length ? result : null;
  }
  function check() {
    waiting = false;
    if (Object.keys(looked).length < list.length) return;
    looked = {};
    if (!changed) return;
    changed = false;
    parent.postMessage({ examAnswers: chosen() }, '*');
  }
  document.addEventListener('click', function (e) {
    if (!touched) { touched = true; looked = {}; }
    if (e.target.matches && e.target.matches('input')) changed = true;
  }, true);
  list.forEach(function (q, i) {
    var answer = q.answer;
    Object.defineProperty(q, 'answer', { enumerable: true, get: function () {
      if (touched) {
        looked[i] = true;
        if (!waiting) { waiting = true; setTimeout(check, 0); }
      }
      return answer;
    } });
  });
  return list;
};

// Pages with their questions written in them. The questions and choices carry their places in the dashboard
// (data-exam-q, data-exam-c); the page has corrected a question once it has read its answer attribute.
window.__examMarkup = function (page) {
  var touched = false, seen = false, choseAt = 0, changed = false, waiting = false;
  var first = {}, marked = {}, picked = {}, looked = {}, lookedNow = {}, open = {};
  var E = Element.prototype, D = Document.prototype;
  var own = { attr: E.getAttribute, all: E.querySelectorAll, docAll: D.querySelectorAll, closest: E.closest };
  function all(root, selector) { return Array.prototype.slice.call((root.nodeType === 9 ? own.docAll : own.all).call(root, selector)); }
  function attr(el, name) { return own.attr.call(el, name); }
  function up(el, selector) { return el && el.nodeType === 1 ? own.closest.call(el, selector) : null; }
  function choicesOf(q) { return all(q, '[data-exam-c]'); }
  function lookOf(c) {
    return ['class', 'style', 'disabled', 'aria-checked', 'aria-pressed', 'aria-selected'].map(function (n) { return attr(c, n) || ''; }).join('|');
  }
  function stateOf(q) { return choicesOf(q).map(lookOf); }
  function same(a, b) { return a.join('~') === b.join('~'); }
  function start() {
    if (touched) return;
    touched = true;
    all(document, '[data-exam-q]').forEach(function (q) { first[attr(q, 'data-exam-q')] = stateOf(q); });
  }
  function visible() {
    return all(document, '[data-exam-q]').filter(function (q) { return q.getClientRects().length; });
  }
  function markOpen() { visible().forEach(function (q) { open[attr(q, 'data-exam-q')] = true; }); }
  function answered(i) { return Boolean(picked[i] && picked[i].length); }
  function complete() {
    for (var i = 0; i < page.total; i++) if (!answered(i)) return false;
    return true;
  }
  // The page went over the whole exam. It may skip the questions left empty, if the student could see them.
  function corrected() {
    var now = 0, blank = 0, missed = 0;
    for (var i = 0; i < page.total; i++) {
      if (answered(i) && lookedNow[i]) now++;
      else if (answered(i)) missed++;
      if (looked[i]) continue;
      if (answered(i) || !open[i]) return false;
      blank++;
    }
    return !blank || (now > 1 && !missed);
  }
  function send() {
    if (!changed) return;
    changed = false;
    parent.postMessage({ examAnswers: JSON.parse(JSON.stringify(picked)) }, '*');
  }
  function check() {
    var done = corrected() && (complete() || Date.now() - choseAt > 1500);
    waiting = false;
    lookedNow = {};
    if (!done) return;
    looked = {};
    send();
  }
  function note(el) {
    if (!touched) return;
    var q = up(el, '[data-exam-q]');
    var list = q ? [q] : all(el, '[data-exam-q]');
    if (!list.length) return;
    seen = true;
    list.forEach(function (item) { looked[attr(item, 'data-exam-q')] = lookedNow[attr(item, 'data-exam-q')] = true; });
    if (!waiting) { waiting = true; markOpen(); setTimeout(check, 0); }
  }
  function pick(q, choice, before) {
    var i = attr(q, 'data-exam-q'), now = stateOf(q), old = JSON.stringify(picked[i] || []), next = picked[i] || [];
    var list = choicesOf(q), inputs = all(q, '[data-exam-c] input[type="radio"], [data-exam-c] input[type="checkbox"]');
    if (!first[i]) first[i] = before;
    function place(c) { return Number(attr(c, 'data-exam-c')); }
    if (inputs.length) next = inputs.filter(function (el) { return el.checked; }).map(function (el) { return place(up(el, '[data-exam-c]')); });
    else if (page.multi.indexOf(Number(i)) >= 0) next = list.filter(function (c, k) { return now[k] !== first[i][k]; }).map(place);
    // A page that takes one answer only does not react to a second click.
    else if (!next.length || !same(now, before)) next = [place(choice)];
    picked[i] = next;
    if (JSON.stringify(next) !== old) changed = true;
    if (!inputs.length && !same(now, first[i])) marked[i] = true;
  }
  function forgetCleared() {
    all(document, '[data-exam-q]').forEach(function (q) {
      var i = attr(q, 'data-exam-q');
      if (marked[i] && same(stateOf(q), first[i])) { delete picked[i]; delete marked[i]; changed = true; }
    });
  }
  window.addEventListener('click', function (e) {
    start();
    var choice = up(e.target, '[data-exam-c]'), q = up(choice, '[data-exam-q]');
    var control = up(e.target, 'button, a, input, [role="button"], [onclick]');
    var before = q && stateOf(q);
    choseAt = q ? Date.now() : 0;
    open = {};
    markOpen();
    setTimeout(function () {
      if (q) pick(q, choice, before);
      forgetCleared();
      // A page that read its answers when it opened gives no sign of correcting.
      if (!q && control && !seen && complete()) send();
    }, 0);
  }, true);
  window.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey || String(e.key).length !== 1 || e.key === ' ') return;
    if (up(e.target, 'input:not([type="radio"]):not([type="checkbox"]), textarea, select')) return;
    // Shortcuts would edit the exam or answer without a click; a number still chooses in the open question.
    e.preventDefault();
    e.stopImmediatePropagation();
    var shown = visible();
    var choice = shown.length === 1 && /[1-9]/.test(e.key) && choicesOf(shown[0])[e.key - 1];
    if (choice) choice.click();
  }, true);

  function names(selector) {
    return page.attrs.some(function (name) { return String(selector).indexOf('[' + name) >= 0; });
  }
  [[E, 'getAttribute'], [E, 'hasAttribute'], [E, 'matches'], [E, 'closest'], [E, 'querySelector'], [E, 'querySelectorAll'], [D, 'querySelector'], [D, 'querySelectorAll']].forEach(function (item) {
    var native = item[0][item[1]], byName = /Attribute$/.test(item[1]);
    item[0][item[1]] = function (value) {
      if (byName ? page.attrs.indexOf(value) >= 0 : names(value)) note(this);
      return native.apply(this, arguments);
    };
  });
  var keys = page.attrs.map(function (name) {
    return name.slice(5).replace(/-([a-z])/g, function (_, letter) { return letter.toUpperCase(); });
  });
  var dataset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'dataset');
  Object.defineProperty(HTMLElement.prototype, 'dataset', { configurable: true, enumerable: true, get: function () {
    var el = this, data = dataset.get.call(el);
    if (!touched || !up(el, '[data-exam-q]')) return data;
    return new Proxy(data, {
      get: function (target, key) { if (keys.indexOf(key) >= 0) note(el); return target[key]; },
      set: function (target, key, value) { target[key] = value; return true; }
    });
  } });
};
</script>
<style>
@media print { html { display: none !important; } }
body { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
input, textarea { -webkit-user-select: text; user-select: text; }
[onclick*="print("], a[download], .tools-btn, #toolsBtn, [data-act="edit"] { display: none !important; }
</style>`;

function withStart(page: string, extra = ''): string {
  const head = /<head[^>]*>/i.exec(page) ?? /<html[^>]*>/i.exec(page) ?? /<!doctype[^>]*>/i.exec(page);
  const at = head ? head.index + head[0].length : 0;
  return page.slice(0, at) + PAGE_START + extra + page.slice(at);
}

function fillQuestionList(html: string, questions: ExamQuestion[]): string | null {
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
  return html.slice(0, list.start) + `window.__examQuestions(${json})` + html.slice(list.end);
}

function fillMarkup(html: string, questions: ExamQuestion[]): string | null {
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const attrs = writeMarkupQuestions(doc, questions);
  if (!attrs) return null;
  const setup = JSON.stringify({
    attrs,
    total: questions.length,
    multi: questions.flatMap((q, idx) => (q.type === 'multiple_choice' ? [idx] : [])),
  });
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '';
  return withStart(doctype + doc.documentElement.outerHTML, `<script>window.__examMarkup(${setup});</script>`);
}

/**
 * The uploaded page as it was made, with the questions and correct answers as they are in the dashboard,
 * and without ways to save or print it. A page whose questions the site cannot read comes without questions,
 * and is shown exactly as it is.
 */
export function buildExamPage(html: string, questions: ExamQuestion[]): string {
  if (questions.length === 0) return withStart(html);
  const listed = fillQuestionList(html, questions);
  return listed ? withStart(listed) : (fillMarkup(html, questions) ?? withStart(html));
}

/** The options chosen in the page, as the dashboard's ids. Null when the page sent something else. */
export function readExamPageAnswers(data: unknown, questions: ExamQuestion[]): Record<string, string[]> | null {
  const chosen = (data as { examAnswers?: Record<string, unknown> } | null)?.examAnswers;
  if (!chosen || typeof chosen !== 'object') return null;
  return Object.fromEntries(
    questions.map((q, idx) => {
      const picked = Array.isArray(chosen[idx]) ? (chosen[idx] as unknown[]) : [];
      return [q.id, picked.flatMap((i) => q.choices[i as number]?.id ?? [])];
    })
  );
}
