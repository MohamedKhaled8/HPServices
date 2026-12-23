import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUIT_MODULES,
  DEFAULT_RETAKE_MODULE_PRICE,
  RETAKE_CHOICE,
  digitalTransformationTotal,
  isRetakeChoice,
  normalizeRetakeModules,
  retakeModuleNames,
  retakeModulePrice,
  retakeProblems,
  retakeSiteLabels,
  retakeSummary,
  retakeColumns
} from './retake.ts';
import { settingsChanges, settingsPatchProblems, type DigitalTransformationSettings } from './configChanges.ts';
import { cuitRequestSpec, fawryCodeText, newAccountPatch, reusableCuitAccount, usableFawryCode } from './cuitApplication.ts';
import { cleanAccountValue, ownAccountProblems, ownCuitAccount } from './ownAccount.ts';

test('the seven modules are the ones we apply for', () => {
  assert.deepEqual(
    CUIT_MODULES.map((m) => m.siteLabel),
    ['Fundamentals of IT', 'Word Processing', 'Presentations', 'Excel', 'Cyber Security', 'Web Search', 'Mobile Applications']
  );
});

test('retake modules keep known ids once, in module order', () => {
  assert.deepEqual(normalizeRetakeModules(['mobile', 'word', 'word', 'nope']), ['word', 'mobile']);
  assert.deepEqual(normalizeRetakeModules(undefined), []);
  assert.deepEqual(normalizeRetakeModules('word'), []);
  assert.deepEqual(retakeSiteLabels(['excel', 'it']), ['Fundamentals of IT', 'Excel']);
  assert.deepEqual(retakeModuleNames(['cyber']), ['الأمن السيبراني']);
});

test('only the retake choice is a retake', () => {
  assert.equal(isRetakeChoice(RETAKE_CHOICE), true);
  assert.equal(isRetakeChoice(` ${RETAKE_CHOICE} `), true);
  assert.equal(isRetakeChoice('اختبار بالعربي'), false);
  assert.equal(isRetakeChoice(undefined), false);
});

test('module price falls back to the default until it is set', () => {
  assert.equal(retakeModulePrice(null), DEFAULT_RETAKE_MODULE_PRICE);
  assert.equal(retakeModulePrice({ retakeModulePrice: 0 }), DEFAULT_RETAKE_MODULE_PRICE);
  assert.equal(retakeModulePrice({ retakeModulePrice: 'x' }), DEFAULT_RETAKE_MODULE_PRICE);
  assert.equal(retakeModulePrice({ retakeModulePrice: 120 }), 120);
});

test('a retake needs at least one module and a language', () => {
  assert.deepEqual(retakeProblems({ modules: ['word'], language: 'العربية' }), []);
  assert.equal(retakeProblems({ modules: [], language: 'العربية' }).length, 1);
  assert.equal(retakeProblems({ modules: ['word'], language: '' }).length, 1);
});

test('a retake pays per module, other choices pay the type price', () => {
  const base = { typePrice: 1050, modulePrice: 100, wantsMalazem: false };
  assert.equal(digitalTransformationTotal({ ...base, trainingChoice: RETAKE_CHOICE, retakeModules: ['word', 'excel'] }), 200);
  assert.equal(
    digitalTransformationTotal({ ...base, trainingChoice: RETAKE_CHOICE, retakeModules: CUIT_MODULES.map((m) => m.id) }),
    700
  );
  assert.equal(digitalTransformationTotal({ ...base, trainingChoice: 'اختبار بالعربي', retakeModules: ['word'] }), 1050);
  assert.equal(
    digitalTransformationTotal({ ...base, wantsMalazem: true, trainingChoice: RETAKE_CHOICE, retakeModules: ['word'] }),
    300
  );
});

const saved: DigitalTransformationSettings = {
  transformationTypes: [{ id: '1', name: 'السادات', price: 1050 }],
  examLanguage: ['اختبار بالعربي'],
  paymentMethods: { instaPay: 'real-insta', cashWallet: 'real-wallet' }
};

test('saving a price change leaves the payment numbers out', () => {
  const patch = settingsChanges(saved, { ...saved, retakeModulePrice: 120 });
  assert.deepEqual(patch, { retakeModulePrice: 120 });
  assert.equal('paymentMethods' in patch, false);
});

test('nothing changed means nothing to save', () => {
  assert.deepEqual(settingsChanges(saved, structuredClone(saved)), {});
});

test('an edited payment number is saved, but never as empty', () => {
  const edited = { ...saved, paymentMethods: { instaPay: 'new', cashWallet: 'real-wallet' } };
  assert.deepEqual(settingsChanges(saved, edited), { paymentMethods: edited.paymentMethods });
  assert.equal(settingsPatchProblems({ paymentMethods: { instaPay: ' ', cashWallet: '' } }).length, 1);
  assert.equal(settingsPatchProblems({ retakeModulePrice: 0 }).length, 1);
  assert.deepEqual(settingsPatchProblems({ retakeModulePrice: 100 }), []);
});

test('the admin table names a retake and its modules', () => {
  assert.equal(
    retakeSummary({ exam_language: RETAKE_CHOICE, retake_modules: ['excel', 'word'], retake_language: 'العربية' }),
    '2 مواد (العربية): معالج النصوص (وورد)، جداول البيانات (إكسل)'
  );
  assert.equal(retakeSummary({ exam_language: 'اختبار بالعربي', retake_modules: ['word'] }), '');
  assert.equal(retakeSummary(null), '');
});

test('the requests table shows a retake as modules, count and language', () => {
  assert.deepEqual(
    retakeColumns({ selectedExamLanguage: RETAKE_CHOICE, retake_modules: ['word', 'excel', 'mobile'], retake_language: 'الإنجليزية' }),
    { modules: 'معالج النصوص (وورد)، جداول البيانات (إكسل)، تطبيقات الموبايل', count: 3, language: 'الإنجليزية' }
  );
  assert.equal(retakeColumns({ exam_language: 'اختبار بالعربي' }), null);
  assert.equal(retakeColumns(undefined), null);
});

test('a new request reuses the account from another request of the same student', () => {
  const records = [
    { requestId: 'r1', cuitEmail: 'a@x.com', cuitAccessCode: 'c1' },
    { requestId: 'r2', cuitEmail: 'b@x.com', cuitAccessCode: 'c2', cuitMailPassword: 'p', cuitBookedAt: '2026-12-16' },
    { requestId: 'r3', cuitEmail: 'only-mailbox@x.com' }
  ];
  assert.deepEqual(reusableCuitAccount(records, 'new'), { cuitEmail: 'b@x.com', cuitMailPassword: 'p', cuitAccessCode: 'c2' });
  assert.deepEqual(reusableCuitAccount(records, 'r2')?.cuitEmail, 'a@x.com');
  assert.equal(reusableCuitAccount([records[2]], 'new'), null);
});

test('a new account takes over and the one before it is kept', () => {
  const account = { cuitEmail: 'new@x.com', cuitAccessCode: 'n1' };
  const first = newAccountPatch({}, account, '77');
  assert.equal(first.cuitNewEmail, 'new@x.com');
  assert.equal(first.cuitRequestId, '77');
  assert.equal('cuitPreviousAccounts' in first, false);
  assert.equal('cuitPreviousAccounts' in newAccountPatch(first, account, '77'), false);

  const older = { cuitEmail: 'z@x.com', cuitMailPassword: '', cuitAccessCode: 'z', cuitRequestId: '' };
  const old = { cuitEmail: 'old@x.com', cuitMailPassword: 'p', cuitAccessCode: 'o1', cuitRequestId: '5' };
  const next = newAccountPatch({ ...old, cuitPreviousAccounts: [older] }, account);
  assert.equal(next.cuitRequestId, '');
  assert.deepEqual(next.cuitPreviousAccounts, [older, old]);
});

test('the automation gets all seven exams, or only the retake modules', () => {
  assert.deepEqual(cuitRequestSpec({ exam_language: 'اختبار بالإنجليزي' }), { examLanguage: 'اختبار بالإنجليزي' });
  assert.deepEqual(
    cuitRequestSpec({ exam_language: RETAKE_CHOICE, retake_language: 'العربية', retake_modules: ['mobile', 'word'] }),
    { examLanguage: 'العربية', retakeModules: ['Word Processing', 'Mobile Applications'] }
  );
});

test("the student's own account is used only when both parts are there, without spaces", () => {
  assert.deepEqual(ownCuitAccount({ cuit_account_email: ' Ali @Gmail.com ', cuit_account_code: ' 69A Wx\u200F ' }), {
    cuitEmail: 'ali@gmail.com',
    cuitMailPassword: '',
    cuitAccessCode: '69AWx'
  });
  assert.equal(ownCuitAccount({ cuit_account_email: 'a@b.com' }), null);
  assert.equal(ownCuitAccount(undefined), null);
  assert.equal(cleanAccountValue(null), '');
});

test('the form says which part of the account is wrong', () => {
  assert.deepEqual(ownAccountProblems('a@b.com', 'x1'), {});
  assert.deepEqual(Object.keys(ownAccountProblems('a@b', '')), ['email', 'code']);
});

test('a payment code is used until it runs out', () => {
  const now = Date.parse('2026-12-22T14:00:00Z');
  const record = { fawryCode: '9762155113', fawryCodeExpiresAt: '2026-12-22T22:00:00Z' };
  assert.equal(usableFawryCode(record, now), '9762155113');
  assert.equal(usableFawryCode(record, now + 9 * 3600000), '');
  assert.equal(fawryCodeText(record, now + 9 * 3600000), '9762155113 (انتهى)');
  assert.equal(usableFawryCode({ fawryCode: '9674087584' }, now), '9674087584');
  assert.equal(fawryCodeText({}, now), '');
});
