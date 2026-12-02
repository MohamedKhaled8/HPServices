import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ERROR_MESSAGE, toErrorMessage } from './errorMessage.ts';

describe('toErrorMessage', () => {
  test('returns trimmed non-empty string directly', () => {
    assert.equal(toErrorMessage('  حدث خطأ في الشبكة  '), 'حدث خطأ في الشبكة');
  });

  test('returns fallback for empty or whitespace string', () => {
    assert.equal(toErrorMessage('   '), DEFAULT_ERROR_MESSAGE);
    assert.equal(toErrorMessage('', 'رسالة بديلة'), 'رسالة بديلة');
  });

  test('extracts message from Error instance or { code, message } object', () => {
    assert.equal(toErrorMessage(new Error('فشل الاتصال')), 'فشل الاتصال');
    assert.equal(
      toErrorMessage({ code: 'PERMISSION_DENIED', message: 'غير مصرح لك بالوصول' }),
      'غير مصرح لك بالوصول'
    );
  });

  test('extracts nested error.message without returning raw object', () => {
    assert.equal(
      toErrorMessage({ error: { code: 403, message: 'انتهت الجلسة' } }),
      'انتهت الجلسة'
    );
  });

  test('falls back to friendly Arabic string for objects without message', () => {
    assert.equal(toErrorMessage({ code: 'INTERNAL_ERROR' }), DEFAULT_ERROR_MESSAGE);
    assert.equal(toErrorMessage(null), DEFAULT_ERROR_MESSAGE);
    assert.equal(toErrorMessage(undefined), DEFAULT_ERROR_MESSAGE);
    assert.equal(toErrorMessage(12345), DEFAULT_ERROR_MESSAGE);
  });
});
