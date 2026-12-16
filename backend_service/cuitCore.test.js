const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('./cuitCore');

test('birth date comes from the national ID', () => {
    assert.equal(c.birthDateFromNationalId('29802151234567'), '1998-02-15');
    assert.equal(c.birthDateFromNationalId('٣٠١٠٦٠١١٢٣٤٥٦٧'), '2001-06-01');
    assert.equal(c.birthDateFromNationalId('32145698703214'), null);
    assert.equal(c.birthDateFromNationalId('29802301234567'), null);
    assert.equal(c.birthDateFromNationalId('123'), null);
});

test('governorates map to the site ids, including those listed by city', () => {
    assert.equal(c.governorateId('القاهرة'), '19');
    assert.equal(c.governorateId('الاسكندرية'), '10');
    assert.equal(c.governorateId('البحيرة'), '4');
    assert.equal(c.governorateId('الوادى الجديد'), '2');
    assert.equal(c.governorateId('جنوب سيناء'), null);
    assert.equal(c.governorateId(''), null);
});

test('picks the earliest appointment, and the second day after the first', () => {
    const options = [
        { value: '', text: 'اختر الموعد...' },
        { value: 'b', text: 'الأربعاء 30 ديسمبر 2026' },
        { value: 'a', text: 'الاثنين 28 ديسمبر 2026' },
        { value: 'c', text: 'السبت 2 يناير 2027' }
    ];
    assert.equal(c.earliestAppointment(options).value, 'a');
    assert.equal(c.earliestAppointment(options, '2026-12-28').value, 'b');
    assert.equal(c.earliestAppointment(options, '2027-01-02'), null);
});

test('applicant data is cleaned and missing data is reported', () => {
    const ok = c.prepareApplicant({
        fullNameEnglish: 'Test  Student Name Four Five', nationalID: '29802151234567',
        phone: '+20 1012345678', address: ' 12/أ - شارع الجيش، شبين. ', governorate: 'المنوفية'
    });
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.applicant.name, 'Test Student Name Four');
    assert.equal(ok.applicant.address, '12 أ شارع الجيش شبين');
    assert.equal(ok.applicant.phone, '01012345678');
    assert.equal(c.prepareApplicant({}).errors.length, 5);
});

test('exam language follows the student choice', () => {
    assert.equal(c.examLanguageLabel('إختبار فقط (بالغة الإنجليزية)'), 'الإنجليزية');
    assert.equal(c.examLanguageLabel('إختبار فقط'), 'العربية');
});

test('payment code is read only when the page labels it', () => {
    assert.equal(c.findPaymentCode('حالة الطلب: مقبول كود الدفع: 9728519262'), '9728519262');
    assert.equal(c.findPaymentCode('الرقم المرجعي ٩٧٢٨٥١٩٢٦٢'), '9728519262');
    assert.equal(c.findPaymentCode('الرقم القومي: 29802151234567 الهاتف: 01012345678'), '');
    assert.equal(c.findPaymentCode('سيتم فتح الطلب للدفع بعد تاكيد الحجز'), '');
});
