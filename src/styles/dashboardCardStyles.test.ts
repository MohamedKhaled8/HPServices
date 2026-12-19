// Guards the home page service cards against styles from other pages.
// Vite bundles every imported stylesheet into one global page, so a bare `.card-title`
// rule written for another screen also restyles the home cards once that screen has
// been opened (this is how the faded, cut-off card titles kept coming back).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const SRC = resolve(import.meta.dirname, '..');
const OWNER = resolve(SRC, 'styles/DashboardPage.css');
const CARD_CLASSES = ['card-title', 'card-desc', 'card-action-oval', 'service-icon-wrapper', 'service-icon-svg'];

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|jsx?)$/.test(name) ? [path] : [];
  });

const importedStylesheets = (): string[] => {
  const sheets = new Set<string>();
  for (const file of sourceFiles(SRC)) {
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(/import\s+['"](\.[^'"]+\.css)['"]/g)) {
      sheets.add(resolve(dirname(file), spec));
    }
  }
  return [...sheets];
};

const selectors = (css: string): string[] =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@;]+)\{/g)]
    .flatMap(([, list]) => list.split(','))
    .map((s) => s.trim())
    .filter(Boolean);

const unscopedCardSelector = (selector: string): boolean =>
  CARD_CLASSES.some((name) => new RegExp(`^\\.${name}(:{1,2}[\\w-]+(\\([^)]*\\))?)*$`).test(selector));

test('only the home page stylesheet styles the service card parts without a parent scope', () => {
  const leaks = importedStylesheets()
    .filter((sheet) => sheet !== OWNER)
    .flatMap((sheet) =>
      selectors(readFileSync(sheet, 'utf8'))
        .filter(unscopedCardSelector)
        .map((selector) => `${relative(SRC, sheet)}: ${selector}`),
    );
  assert.deepEqual(leaks, []);
});

test('the guard recognises a leaking rule and ignores scoped ones', () => {
  assert.equal(unscopedCardSelector('.card-title'), true);
  assert.equal(unscopedCardSelector('.card-title:hover'), true);
  assert.equal(unscopedCardSelector('.folder-preview-card .card-title'), false);
  assert.equal(unscopedCardSelector('.card-title-doc'), false);
});
