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
        phone: '+20 1012345678'
    });
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.applicant.name, 'Test Student Name Four');
    assert.equal(ok.applicant.phone, '01012345678');
    assert.equal(c.prepareApplicant({}).errors.length, 3);
});

test('every applicant gets the fixed Cairo address, whatever the student profile holds', () => {
    const base = { fullNameEnglish: 'Test Student Name Four', nationalID: '29802151234567', phone: '01012345678' };
    for (const profile of [{}, { address: '', governorate: '' }, { address: '12 شارع الجيش شبين', governorate: 'المنوفية' }, { governorate: 'جنوب سيناء' }]) {
        const { applicant, errors } = c.prepareApplicant({ ...base, ...profile });
        assert.deepEqual(errors, []);
        assert.equal(applicant.address, c.FIXED_ADDRESS);
        assert.equal(applicant.govId, c.governorateId('القاهرة'));
    }
    assert.equal(c.governorateId(c.FIXED_GOVERNORATE), '19');
});

test('exam language follows the student choice', () => {
    assert.equal(c.examLanguageLabel('إختبار فقط (بالغة الإنجليزية)'), 'الإنجليزية');
    assert.equal(c.examLanguageLabel('إختبار فقط'), 'العربية');
    assert.equal(c.examLanguageLabel('اختبار انجليزي'), 'الإنجليزية');
    assert.equal(c.examLanguageLabel('اختبار عربي'), 'العربية');
});

test('payment code is read only when the page labels it', () => {
    assert.equal(c.findPaymentCode('حالة الطلب: مقبول كود الدفع: 9728519262'), '9728519262');
    assert.equal(c.findPaymentCode('الرقم المرجعي ٩٧٢٨٥١٩٢٦٢'), '9728519262');
    assert.equal(c.findPaymentCode('الرقم القومي: 29802151234567 الهاتف: 01012345678'), '');
    assert.equal(c.findPaymentCode('سيتم فتح الطلب للدفع بعد تاكيد الحجز'), '');
});

test('a first application asks for all seven exams, a retake for its own modules', () => {
    assert.deepEqual(c.requestModules(undefined), { retake: false, modules: c.CUIT_EXAMS, errors: [] });
    assert.deepEqual(c.requestModules(['Excel', 'Word Processing']), {
        retake: true,
        modules: ['Word Processing', 'Excel'],
        errors: []
    });
    assert.equal(c.requestModules([]).errors.length, 1);
    assert.equal(c.requestModules(['Excel', 'Digital Marketing']).errors.length, 1);
});

test('reads the request id from the site links', () => {
    assert.equal(c.siteRequestIdFrom('https://cuit.scu.eg/request-appointments/15381'), '15381');
    assert.equal(c.siteRequestIdFrom('https://cuit.scu.eg/applicant/request/15381/edit'), '15381');
    assert.equal(c.siteRequestIdFrom('https://cuit.scu.eg/applicant/requests'), '');
});

test('never adds a second request when one can be finished or already exists', () => {
    const booked = { id: '1', type: 'اختبار فقط', canBook: false };
    const openRetake = { id: '2', type: 'اعاده اختبار', canBook: true };
    assert.deepEqual(c.planNewRequest([], false), { add: true });
    assert.deepEqual(c.planNewRequest([booked], true), { add: true });
    assert.deepEqual(c.planNewRequest([booked, openRetake], true), { resumeId: '2' });
    assert.deepEqual(c.planNewRequest([{ ...booked, canBook: true }], false), { resumeId: '1' });
    assert.ok(c.planNewRequest([booked], false).error);
});

test('the code in an HTML email is read from its text, not from colours or styles', () => {
    const html = '<html><head><style>p{color:#111111}</style></head><body style="color:#333333"><p>رمز التحقق</p><b>482913</b>&nbsp;&#160123;</body></html>';
    assert.equal(c.htmlToText(html).match(/\b\d{6}\b/)[0], '482913');
    assert.equal(c.htmlToText(undefined), '');
});

test('a mail domain is dropped only when DNS clearly says it cannot receive mail', () => {
    assert.equal(c.hasMailRecords({ Status: 0, Answer: [{ type: 15 }] }), true);
    assert.equal(c.hasMailRecords({ Status: 3 }), false);
    assert.equal(c.hasMailRecords({ Status: 0 }), false);
    assert.equal(c.hasMailRecords({ Status: 2 }), true);
    assert.equal(c.hasMailRecords(null), true);
});

test('an existing account is recognised by its national ID, not by a used phone alone', () => {
    assert.equal(c.isAlreadyRegistered('هذا الرقم القومي / رقم جواز السفر مستخدم بالفعل. رقم الهاتف مستخدم بالفعل.'), true);
    assert.equal(c.isAlreadyRegistered('رقم الهاتف مستخدم بالفعل.'), false);
    assert.equal(c.isAlreadyRegistered('الرقم القومي غير صحيح. رقم الهاتف مستخدم بالفعل.'), false);
    assert.equal(c.isAlreadyRegistered(''), false);
});

test('a used email is told apart from other refusals', () => {
    assert.equal(c.isEmailTaken('البريد الإلكتروني مستخدم بالفعل.'), true);
    assert.equal(c.isEmailTaken('The email has already been taken.'), true);
    assert.equal(c.isEmailTaken('البريد الإلكتروني غير صحيح.'), false);
    assert.equal(c.isEmailTaken('هذا الرقم القومي مستخدم بالفعل.'), false);
    assert.equal(c.isEmailTaken(''), false);
});

test("a student's own account carries on from the request they started", () => {
    const booked = { id: '9', type: c.SERVICE_TYPES.exam, canBook: false, pay: '/applicant/confirm-request/9' };
    const newer = { ...booked, id: '10' };
    assert.deepEqual(c.planNewRequest([booked, newer], false, true), { resumeId: '10' });
    assert.deepEqual(c.planNewRequest([booked, { ...booked, id: '8', canBook: true }], false, true), { resumeId: '8' });
    assert.deepEqual(c.planNewRequest([], false, true), { add: true });
    assert.ok(c.planNewRequest([{ ...booked, pay: '' }], false, true).error);
    assert.ok(c.planNewRequest([booked], false).error);
});

test('the booked dates are read from the fees page', () => {
    const page = 'موعد اختبار\n يوم أول منح :\n الاثنين 28 ديسمبر 2026\n موعد اختبار يوم ثاني منح : الثلاثاء 29 ديسمبر 2026 تكلفة الطلب: 910';
    assert.deepEqual(c.bookedDates(page), ['2026-12-28', '2026-12-29']);
    assert.deepEqual(c.bookedDates('لا يوجد حجز'), []);
});

test('a Fawry code runs out when its page says so', () => {
    const now = Date.parse('2026-12-22T14:00:00Z');
    assert.equal(c.fawryExpiry('Code will expire after 8 Hour(s)', now), '2026-12-22T22:00:00.000Z');
    assert.equal(c.fawryExpiry('Code will expire after 2 Day(s)', now), '2026-12-24T14:00:00.000Z');
    assert.equal(c.fawryExpiry('', now), '2026-12-22T22:00:00.000Z');
});
