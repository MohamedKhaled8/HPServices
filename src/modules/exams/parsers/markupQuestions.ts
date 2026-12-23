import type { ExamQuestion } from '../domain/types.ts';
import { TRUE_FALSE_TEXT } from './scriptQuestions.ts';

/**
 * Exam pages that have their questions written in the page itself: a block per question, with its choices
 * as buttons or inputs and the right answer noted on the block (`data-ans="د"`) or on the choice (`data-correct`).
 */

const ANSWER_ATTRS = ['data-ans', 'data-answer', 'data-correct', 'data-correct-answer', 'data-right', 'data-right-answer', 'data-solution'];
/** What a page may call a choice by. `text` is its words, `full` its words with the letter before them. */
const KEY_ATTRS = ['data-val', 'data-value', 'data-choice', 'data-option', 'data-opt', 'data-letter', 'data-key', 'data-index', 'data-idx', 'data-i', 'value'];
const CHOICE_FLAGS = ['data-correct', 'data-is-correct', 'data-right', 'data-answer'];
const BLOCKS = ['.question', '[data-question]', 'fieldset', '.quiz-question', '.exam-question', ...ANSWER_ATTRS.map((a) => `[${a}]`)].join(',');
const NAMED_CHOICES = '.choice, .option, .opt, .answer, [role="radio"], [role="option"]';
const QUESTION_TEXT = '.question-text, .q-text, .q-title, .qt, [data-question-text], h1, h2, h3, h4, h5, h6, legend, p';
const EXPLANATION = '[class*="expl"], [class*="why"], [class*="reason"]';
const LETTER = /^\s*[([]?\s*(هـ|[A-Za-zء-ي0-9٠-٩])\s*[)\].:-]\s*/;
const LETTER_ROWS = ['أبجدهوزح', 'ABCDEFGH', 'abcdefgh', '12345678', '١٢٣٤٥٦٧٨'];

interface MarkupChoice {
  el: Element;
  /** The letter before the words, as it is written in the page: «أ) ». */
  letter: string;
  text: string;
}

type AnswerNote =
  | { on: 'block'; attr: string; key: string; separator: string }
  | { on: 'choice'; attr: string; yes: string; no: string | null };

interface MarkupQuestion {
  block: Element;
  textEl: Element;
  text: string;
  isTrueFalse: boolean;
  /** For true/false: the "true" choice first, as the dashboard stores it. */
  choices: MarkupChoice[];
  correct: number[];
  answer: AnswerNote;
}

const clean = (text: string | null | undefined): string => String(text ?? '').replace(/\s+/g, ' ').trim();

function textNodes(root: Node): Text[] {
  if (root.nodeType === 3) return clean(root.nodeValue) ? [root as Text] : [];
  if (/^(SCRIPT|STYLE)$/.test(root.nodeName)) return [];
  return Array.from(root.childNodes).flatMap(textNodes);
}

/** Replaces the words of an element and keeps its inner elements. */
function setWords(nodes: Text[], text: string): void {
  nodes.forEach((node, i) => {
    node.nodeValue = i === 0 ? text : '';
  });
}

const holdsInput = (el: Element) => el.matches('input') || Boolean(el.querySelector('input[type="radio"], input[type="checkbox"]'));
const holdsKey = (el: Element) => KEY_ATTRS.some((attr) => attr !== 'value' && (el.hasAttribute(attr) || el.querySelector(`[${attr}]`)));

function findChoices(block: Element): Element[] {
  const all = Array.from(block.querySelectorAll(`button, label, ${NAMED_CHOICES}, ${KEY_ATTRS.filter((a) => a !== 'value').map((a) => `[${a}]`).join(',')}`)).filter(
    (el) => clean(el.textContent)
  );
  // A list around the choices is not a choice itself.
  const single = all.filter((el) => all.filter((other) => other !== el && el.contains(other) && !all.some((mid) => mid !== el && mid !== other && el.contains(mid) && mid.contains(other))).length < 2);
  const outer = single.filter((el) => !single.some((other) => other !== el && other.contains(el)));
  // The block may also have buttons such as «تحقق» or «التالي».
  for (const kind of [holdsInput, holdsKey, (el: Element) => el.matches(NAMED_CHOICES)]) {
    const same = outer.filter(kind);
    if (same.length >= 2) return same;
  }
  return [];
}

function readChoices(els: Element[]): MarkupChoice[] {
  const read = els.map((el) => {
    const nodes = textNodes(el);
    const apart = nodes.length > 1 && /^[([]?\s*(هـ|[A-Za-zء-ي0-9٠-٩])\s*[)\].:-]?$/.test(clean(nodes[0].nodeValue));
    const words = clean((apart ? nodes.slice(1) : nodes).map((n) => n.nodeValue).join(''));
    const letter = apart ? '' : LETTER.exec(words)?.[0] ?? '';
    return { el, apart, letter, words };
  });
  const lettered = read.every((c) => c.letter && c.words.length > c.letter.length);
  return read.map(({ el, letter, words }) => (lettered ? { el, letter, text: words.slice(letter.length) } : { el, letter: '', text: words }));
}

/** «أ» of «أ) » */
const letterOf = (choice: MarkupChoice): string => LETTER.exec(choice.letter)?.[1] ?? '';

/** The text nodes of a choice's words, without a letter that has its own element. */
function wordNodes(choice: MarkupChoice): Text[] {
  const nodes = textNodes(choice.el);
  return nodes.length > 1 && /^[([]?\s*(هـ|[A-Za-zء-ي0-9٠-٩])\s*[)\].:-]?$/.test(clean(nodes[0].nodeValue)) ? nodes.slice(1) : nodes;
}

function keyOf(choice: MarkupChoice, key: string): string {
  if (key === 'text') return choice.text;
  if (key === 'full') return clean(choice.letter + choice.text);
  if (key === 'first') return letterOf(choice);
  const holder = choice.el.hasAttribute(key) ? choice.el : choice.el.querySelector(`[${key}]`);
  return clean(holder?.getAttribute(key));
}

function readAnswer(block: Element, choices: MarkupChoice[]): { correct: number[]; answer: AnswerNote } | null {
  for (const attr of ANSWER_ATTRS) {
    const noted = clean(block.getAttribute(attr));
    if (!noted) continue;
    for (const key of [...KEY_ATTRS, 'text', 'full', ...(choices.every((c) => c.letter) ? ['first'] : [])]) {
      const keys = choices.map((c) => keyOf(c, key));
      if (keys.some((k) => !k) || new Set(keys).size < keys.length) continue;
      if (keys.includes(noted)) return { correct: [keys.indexOf(noted)], answer: { on: 'block', attr, key, separator: ',' } };
      const separator = /[,،|;]/.exec(noted)?.[0];
      const several = separator ? noted.split(separator).map((part) => keys.indexOf(clean(part))) : [];
      if (separator && several.every((i) => i >= 0)) return { correct: several, answer: { on: 'block', attr, key, separator } };
    }
  }
  for (const attr of CHOICE_FLAGS) {
    const values = choices.map((c) => (c.el.hasAttribute(attr) ? c.el : c.el.querySelector(`[${attr}]`))?.getAttribute(attr) ?? null);
    const correct = values.flatMap((v, i) => (v !== null && /^(true|1|yes|)$/i.test(v.trim()) ? [i] : []));
    if (correct.length === 0 || correct.length === choices.length) continue;
    const no = values.find((_, i) => !correct.includes(i)) ?? null;
    return { correct, answer: { on: 'choice', attr, yes: values[correct[0]]!, no } };
  }
  return null;
}

function readQuestion(block: Element): MarkupQuestion | null {
  const els = findChoices(block);
  if (els.length < 2) return null;
  const before = Array.from(block.querySelectorAll('*')).filter(
    (el) =>
      Array.from(el.childNodes).some((n) => n.nodeType === 3 && clean(n.nodeValue)) &&
      !el.contains(els[0]) &&
      Boolean(el.compareDocumentPosition(els[0]) & 4)
  );
  const named = before.filter((el) => el.closest(QUESTION_TEXT) && block.contains(el.closest(QUESTION_TEXT)));
  const textEl = (named.length > 0 ? named : before).sort((a, b) => clean(b.textContent).length - clean(a.textContent).length)[0];
  if (!textEl) return null;

  let choices = readChoices(els);
  const isTrueFalse = choices.length === 2 && choices.every((c) => TRUE_FALSE_TEXT.test(c.text));
  if (isTrueFalse && /^(?:خطأ|غلط|false)$/i.test(choices[0].text)) choices = [choices[1], choices[0]];
  const found = readAnswer(block, choices);
  return found && { block, textEl, text: clean(textEl.textContent), isTrueFalse, choices, ...found };
}

/** Null unless every question of the page is understood, answer included. */
export function readMarkupQuestions(doc: Document): MarkupQuestion[] | null {
  const candidates = Array.from(doc.querySelectorAll(BLOCKS)).filter((el) => findChoices(el).length >= 2);
  const blocks = candidates.filter((el) => !candidates.some((other) => other !== el && el.contains(other)));
  const questions = blocks.map(readQuestion);
  return questions.length > 0 && questions.every((q) => q !== null) ? (questions as MarkupQuestion[]) : null;
}

const stamp = () => Date.now().toString(36);
const random = () => Math.random().toString(36).slice(2, 6);
const placeIn = (id: string, pattern: RegExp): number => Number(pattern.exec(id)?.[1] ?? -1);
const questionPlace = (id: string) => placeIn(id, /^mq_[a-z0-9]+_(\d+)_/);
const choicePlace = (id: string) => placeIn(id, /^mc\d+_[a-z0-9]+_(\d+)_/);

export function toExamQuestions(found: MarkupQuestion[]): ExamQuestion[] {
  return found.map((q, qIdx) => {
    const choices = q.choices.map((c, cIdx) => ({ id: `mc${qIdx}_${stamp()}_${cIdx}_${random()}`, text: c.text }));
    return {
      id: `mq_${stamp()}_${qIdx}_${random()}`,
      type: q.isTrueFalse ? 'true_false' : q.correct.length > 1 ? 'multiple_choice' : 'single_choice',
      text: q.text,
      choices,
      correctChoiceIds: q.correct.map((i) => choices[i].id),
      needsReview: false,
    };
  });
}

/** The part of the page that holds only this element of the group. */
function ownPart(el: Element, group: Element[], limit: Element | null): Element {
  let part = el;
  while (part.parentElement && part.parentElement !== limit && !group.some((other) => other !== el && part.parentElement!.contains(other))) part = part.parentElement;
  return part;
}

/** Puts the new parts where the old ones were, in the new order. */
function rearrange(before: Element[], after: Element[]): void {
  if (before.length === after.length && before.every((el, i) => el === after[i])) return;
  const places = before.map((el) => {
    const place = el.ownerDocument.createComment('');
    el.replaceWith(place);
    return place;
  });
  after.forEach((el, i) => (places[i] ? places[i].replaceWith(el) : after[i - 1]?.after(el)));
  places.slice(after.length).forEach((place) => place.remove());
}

function renameCopies(root: Element, suffix: string, alsoGroups: boolean): void {
  [root, ...Array.from(root.querySelectorAll('*'))].forEach((el) => {
    if (el.id) el.id += suffix;
    const target = el.getAttribute('for');
    if (target) el.setAttribute('for', target + suffix);
    const name = el.getAttribute('name');
    if (alsoGroups && name) el.setAttribute('name', name + suffix);
    el.removeAttribute('checked');
  });
}

function writeChoices(raw: MarkupQuestion, q: ExamQuestion, isCopy: boolean): MarkupChoice[] {
  if (raw.isTrueFalse && q.type === 'true_false') return raw.choices;
  const els = raw.choices.map((c) => c.el);
  const parts = els.map((el) => ownPart(el, els, raw.block));
  const asWritten = els.every((el, i) => i === 0 || Boolean(els[i - 1].compareDocumentPosition(el) & 4));
  const row = LETTER_ROWS.find((r) => raw.choices[0].letter && r.includes(letterOf(raw.choices[0])));

  const next = q.choices.map((choice, i) => {
    const at = isCopy ? i : choicePlace(choice.id);
    if (raw.choices[at]) return { part: parts[at], choice: raw.choices[at], text: choice.text, isNew: false };
    const last = raw.choices.length - 1;
    els[last].setAttribute('data-exam-copy', '');
    const part = parts[last].cloneNode(true) as Element;
    els[last].removeAttribute('data-exam-copy');
    const el = part.hasAttribute('data-exam-copy') ? part : part.querySelector('[data-exam-copy]')!;
    el.removeAttribute('data-exam-copy');
    renameCopies(part, `_new${i}`, false);
    return { part, choice: { ...raw.choices[last], el }, text: choice.text, isNew: true };
  });

  const moved = next.length !== parts.length || next.some((n, i) => n.choice !== raw.choices[i]);
  if (moved || !asWritten) rearrange(asWritten ? parts : [...parts].reverse(), next.map((n) => n.part));
  return next.map(({ choice, text, isNew }, i) => {
    const oldMark = letterOf(choice);
    const mark = (moved && row?.[i]) || oldMark;
    const letter = choice.letter.replace(oldMark, mark);
    if (isNew || mark !== oldMark) {
      [choice.el, ...Array.from(choice.el.querySelectorAll('*'))].forEach((node) =>
        KEY_ATTRS.forEach((attr) => {
          if (oldMark && clean(node.getAttribute(attr)) === oldMark) node.setAttribute(attr, mark);
          else if (isNew && node.hasAttribute(attr)) node.setAttribute(attr, `new${i}`);
        })
      );
    }
    if (isNew || mark !== oldMark || text.trim() !== choice.text) setWords(wordNodes(choice), letter + text.trim());
    return { el: choice.el, letter, text: text.trim() };
  });
}

function writeAnswer(raw: MarkupQuestion, choices: MarkupChoice[], correct: number[]): void {
  const { answer, block } = raw;
  if (answer.on === 'choice') {
    choices.forEach((c, i) => {
      const holder = c.el.hasAttribute(answer.attr) ? c.el : c.el.querySelector(`[${answer.attr}]`) ?? c.el;
      const value = correct.includes(i) ? answer.yes : answer.no;
      if (value === null) holder.removeAttribute(answer.attr);
      else holder.setAttribute(answer.attr, value);
    });
    return;
  }
  const old = block.getAttribute(answer.attr) ?? '';
  const noted = correct.map((i) => keyOf(choices[i], answer.key)).join(answer.separator);
  const oldText = raw.choices[raw.correct[0]]?.text;
  const newText = choices[correct[0]]?.text;
  if (noted !== clean(old)) block.setAttribute(answer.attr, noted);
  if (!oldText || !newText || (noted === clean(old) && oldText === newText)) return;
  // Some pages also keep the right answer in words, to show it after a wrong one: «د — كل ما سبق».
  Array.from(block.attributes).forEach(({ name, value }) => {
    if (name === answer.attr || !value.endsWith(oldText)) return;
    const head = value.slice(0, -oldText.length);
    block.setAttribute(name, (head.startsWith(old) ? noted + head.slice(old.length) : head) + newText);
  });
}

function writeNumber(raw: MarkupQuestion, from: number, to: number): void {
  if (from === to) return;
  const arabic = (n: number) => String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
  for (const node of textNodes(raw.block)) {
    if (raw.choices.some((c) => c.el.contains(node)) || raw.textEl.contains(node)) continue;
    const text = node.nodeValue!;
    const digits = /[0-9٠-٩]+/.exec(text)?.[0];
    if (digits !== String(from + 1) && digits !== arabic(from + 1)) continue;
    node.nodeValue = text.replace(digits, digits === String(from + 1) ? String(to + 1) : arabic(to + 1));
    return;
  }
}

/**
 * Writes the dashboard's questions into the page: words, answers, order, added and deleted ones.
 * Marks every question (`data-exam-q`) and choice (`data-exam-c`) with its place in the dashboard.
 * Returns the attributes the page keeps its answers in; null when the page's questions cannot be found.
 */
export function writeMarkupQuestions(doc: Document, questions: ExamQuestion[]): string[] | null {
  const found = readMarkupQuestions(doc);
  if (!found) return null;
  const blocks = found.map((f) => f.block);
  const parts = blocks.map((el) => (blocks.length > 1 ? ownPart(el, blocks, doc.body) : el));
  const copies = parts.map((part, i) => {
    blocks[i].setAttribute('data-exam-copy', '');
    const copy = part.cloneNode(true) as Element;
    blocks[i].removeAttribute('data-exam-copy');
    return copy;
  });

  const next = questions.map((q, idx) => {
    const at = questionPlace(q.id);
    let raw = found[at];
    let part = parts[at];
    let from = at;
    if (!raw) {
      const alike = found.findIndex((f) => f.isTrueFalse === (q.type === 'true_false') && f.choices.length === q.choices.length);
      from = alike >= 0 ? alike : Math.max(found.findIndex((f) => !f.isTrueFalse), 0);
      part = copies[from].cloneNode(true) as Element;
      const block = part.hasAttribute('data-exam-copy') ? part : part.querySelector('[data-exam-copy]')!;
      block.removeAttribute('data-exam-copy');
      renameCopies(part, `_q${idx}`, true);
      raw = readQuestion(block)!;
      block.querySelectorAll(EXPLANATION).forEach((el) => setWords(textNodes(el), ''));
    }
    if (q.text.trim() !== raw.text) setWords(textNodes(raw.textEl), q.text.trim());
    writeNumber(raw, from, idx);
    const choices = writeChoices(raw, q, raw !== found[at]);
    writeAnswer(raw, choices, q.choices.flatMap((c, i) => (q.correctChoiceIds.includes(c.id) ? [i] : [])));
    raw.block.setAttribute('data-exam-q', String(idx));
    choices.forEach((c, i) => c.el.setAttribute('data-exam-c', String(i)));
    return part;
  });
  rearrange(parts, next);
  return [...new Set(found.map((f) => f.answer.attr))];
}
