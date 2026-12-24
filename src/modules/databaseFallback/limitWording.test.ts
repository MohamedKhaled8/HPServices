import test from 'node:test';
import assert from 'node:assert/strict';
import { isStudentsOwnSecret } from '../../../api/_passwordRules.ts';
import { toErrorMessage } from '../../utils/errorMessage.ts';
import { TRY_AGAIN_MESSAGE, withoutLimitWords } from '../../utils/limitWords.ts';
import { createGate } from './gate.ts';

const WORDS = /quota|exhausted|كوت|حصة|الحد اليومي/i;
const refusal = () => Object.assign(new Error('Quota exceeded.'), { code: 'resource-exhausted' });

test('no limit wording survives, and other messages stay as they are', () => {
  for (const text of [
    'Quota exceeded.',
    '8 RESOURCE_EXHAUSTED: Quota exceeded.',
    'خطأ: Quota exceeded.',
    'انتهت الحصة اليومية لـ Firebase',
    'الكوتا خلصت',
    'User Rate Limit Exceeded',
    'فشلت الأتمتة: HTTP 429',
  ]) {
    assert.equal(withoutLimitWords(text), TRY_AGAIN_MESSAGE, text);
    assert.equal(toErrorMessage(new Error(text)), TRY_AGAIN_MESSAGE, text);
  }
  for (const text of ['كلمة المرور غير صحيحة', 'تم حفظ الطلب رقم 4291', 'رقم الهاتف 01042900429 مسجل', 'يرجى اختيار ملف فيديو أولاً.']) {
    assert.equal(withoutLimitWords(text), text);
  }
});

test('when neither database can answer, reading, saving and live lists give the neutral message', async () => {
  const doc = { type: 'document', path: 'students/a', id: 'a', firestore: {} };
  const refuse = async () => {
    throw refusal();
  };
  const native = {
    getDoc: refuse,
    getDocs: refuse,
    getCountFromServer: refuse,
    runTransaction: refuse,
    onSnapshot: (_t: unknown, _o: unknown, _next: unknown, error: (e: unknown) => void) => {
      queueMicrotask(() => error(refusal()));
      return () => undefined;
    },
  };
  const site = { onCopy: false, onChange: () => () => undefined, suspect: async () => undefined, mirror: () => undefined };
  const gate = createGate(native as any, site as any, { visible: () => true, wait: () => new Promise(() => undefined) });
  const list = { type: 'collection', path: 'students', firestore: {} };
  const attempts: Record<string, () => Promise<unknown>> = {
    getDoc: () => gate.getDoc(doc as any),
    getDocs: () => gate.getDocs(list as any),
    count: () => gate.getCountFromServer(list as any),
    save: () => gate.updateDoc(doc as any, { a: 1 }),
    transaction: () => gate.runTransaction({} as any, async () => 1),
    live: () => new Promise((_, reject) => gate.onSnapshot(doc as any, () => undefined, reject)),
  };
  for (const [name, attempt] of Object.entries(attempts)) {
    await assert.rejects(attempt, (err: any) => {
      assert.equal(err.message, TRY_AGAIN_MESSAGE, name);
      assert.doesNotMatch(err.message, WORDS);
      assert.equal(err.code, 'resource-exhausted', name);
      return true;
    });
  }
});

test('a password can be set without signing in only by someone who types what the student has on file', () => {
  const student = { password: 'secret12', nationalID: '29901011234567', whatsappNumber: '01012345678' };
  assert.equal(isStudentsOwnSecret(student, 'secret12'), true);
  assert.equal(isStudentsOwnSecret(student, '29901011234567'), true);
  assert.equal(isStudentsOwnSecret(student, '01012345678'), true);
  assert.equal(isStudentsOwnSecret(student, 'attacker1'), false);
  assert.equal(isStudentsOwnSecret({}, 'attacker1'), false);
  assert.equal(isStudentsOwnSecret({ password: '' }, ''), false);
  assert.equal(isStudentsOwnSecret(undefined, 'attacker1'), false);
});
