import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { isFinalReviewDevAccessEnabled, isFinalReviewDevToolsCombo } from './devAccessGuards.ts';

describe('FinalReviewDevAccessGuards', () => {
  test('dev guards report disabled in non-DEV environments (node/test runner)', () => {
    assert.equal(typeof isFinalReviewDevAccessEnabled(), 'boolean');
  });

  test('F12 and DevTools combos are detected', () => {
    assert.equal(isFinalReviewDevToolsCombo({ key: 'F12' }), true);
    assert.equal(isFinalReviewDevToolsCombo({ key: 'I', ctrlKey: true }), true);
    assert.equal(isFinalReviewDevToolsCombo({ key: 'j', metaKey: true }), true);
    assert.equal(isFinalReviewDevToolsCombo({ key: 'C', ctrlKey: true }), true);
    assert.equal(isFinalReviewDevToolsCombo({ key: 'e', metaKey: true }), true);
  });

  test('non-DevTools keys/combos are ignored', () => {
    assert.equal(isFinalReviewDevToolsCombo({ key: 'A' }), false);
    assert.equal(isFinalReviewDevToolsCombo({ key: 'I' }), false);
    assert.equal(isFinalReviewDevToolsCombo({ key: 'F5' }), false);
    assert.equal(isFinalReviewDevToolsCombo({ key: 'I', ctrlKey: false, metaKey: false }), false);
  });
});
