// Payment numbers must come only from each service's saved settings. A number written in the
// code once got saved over the admin's real numbers and shown to students instead of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const SRC = resolve(import.meta.dirname, '..');
const OLD_NUMBERS = ['01050889591', '01017180923', 'raoufpk97@instapay'];
// Recognises the old numbers on purpose, or keeps unused legacy helpers nobody calls.
const ALLOWED_FILES = ['utils/servicePaymentNumber.ts', 'utils/validation.ts'];

const sourceFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return sourceFiles(path);
  return /\.(tsx?|jsx?)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
});

test('no page writes an old payment number in its code', () => {
  const found = sourceFiles(SRC)
    .filter((file) => !ALLOWED_FILES.includes(relative(SRC, file).replace(/\\/g, '/')))
    .flatMap((file) => readFileSync(file, 'utf8').split('\n')
      .map((line, i) => ({ line, at: `${relative(SRC, file)}:${i + 1}` }))
      .filter(({ line }) => !/placeholder=/.test(line) && OLD_NUMBERS.some((n) => line.includes(n)))
      .map(({ at }) => at));
  assert.deepEqual(found, []);
});
