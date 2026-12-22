import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestSearchKeyword, requestSearchKeywords } from './searchKeywords.ts';

const words = new Set(
  requestSearchKeywords(
    {
      full_name_arabic: 'أحمد  مُحمد عبد الرحمن',
      full_name_english: 'Ahmed Mohamed',
      national_id: '٢٩٩٠١٠١١٢٣٤٥٦٧',
      whatsapp_number: '+201012345678',
      email: 'Ahmed.M@Example.com'
    },
    'StudentUid99'
  )
);
const finds = (typed: string) => words.has(requestSearchKeyword(typed));

test('a request is found by the start of any word of the name, and by names in a row', () => {
  for (const typed of ['احمد', 'أحمد', 'محمد', 'عبد الر', 'احمد محمد', 'محمد عبد', 'ahmed mo', 'Moham', 'عبد الرحمن ']) {
    assert.equal(finds(typed), true, typed);
  }
  assert.equal(finds('محمود'), false);
  assert.equal(finds('احمد عبد'), false);
});

test('a request is found by the start of its national ID, phone or email', () => {
  for (const typed of ['29901011234567', '2990101', '٢٩٩٠١', '01012345678', '0101234', '1012345678', '+201012345678', '00201012345678', '010 1234', 'ahmed.m@ex', 'studentuid99']) {
    assert.equal(finds(typed), true, typed);
  }
});

test('too little text is not searched for', () => {
  for (const typed of ['', ' ', 'م', '01', '5']) assert.equal(requestSearchKeyword(typed), '', typed);
});

test('a request with no data has no words, and a long name keeps the list small', () => {
  assert.deepEqual(requestSearchKeywords(undefined), []);
  assert.ok(words.size < 200, String(words.size));
  const long = requestSearchKeywords({ full_name_arabic: 'محمد عبدالرحمن '.repeat(6) });
  assert.ok(long.length < 400, String(long.length));
});
