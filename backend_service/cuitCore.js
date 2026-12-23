// Pure rules for the new digital transformation site (cuit.scu.eg). No network, no browser.

const CUIT_GOVERNORATES = {
    'أسوان': '17', 'أسيوط': '24', 'الأقصر': '11', 'الإسكندرية': '10', 'الإسماعيلية': '33', 'الجيزة': '1',
    'الدقهلية': '13', 'السويس': '23', 'الغربية': '25', 'الفيوم': '16', 'القاهرة': '19', 'القليوبية': '15',
    'المنوفية': '26', 'المنيا': '14', 'الوادي الجديد': '2', 'بني سويف': '3', 'بورسعيد': '18', 'دمياط': '28',
    'سوهاج': '5', 'شمال سيناء': '6', 'قنا': '27', 'كفر الشيخ': '22', 'مطروح': '8',
    // The site lists these by their main city.
    'الشرقية': '12', 'البحيرة': '4', 'البحر الأحمر': '7'
};

/** The five mandatory programs plus the two electives we take. Matched on the English part of the label. */
const CUIT_EXAMS = [
    'Fundamentals of IT', 'Word Processing', 'Presentations', 'Excel', 'Cyber Security',
    'Web Search', 'Mobile Applications'
];

const ARABIC_MONTHS = ['يناير', 'فبراير', 'مارس', 'ابريل', 'مايو', 'يونيو', 'يوليو', 'اغسطس', 'سبتمبر', 'اكتوبر', 'نوفمبر', 'ديسمبر'];

const normalizeArabic = (text) =>
    String(text || '')
        .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
        .replace(/[أإآ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/\s+/g, ' ')
        .trim();

const digitsOnly = (value) => normalizeArabic(value).replace(/\D/g, '');

/** YYYY-MM-DD from an Egyptian national ID, or null when the ID is not valid. */
function birthDateFromNationalId(nationalID) {
    const m = digitsOnly(nationalID).match(/^([23])(\d{2})(\d{2})(\d{2})\d{7}$/);
    if (!m) return null;
    const iso = `${m[1] === '2' ? '19' : '20'}${m[2]}-${m[3]}-${m[4]}`;
    const date = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

function governorateId(name) {
    const wanted = normalizeArabic(name).replace(/^محافظه /, '');
    const key = Object.keys(CUIT_GOVERNORATES).find((g) => normalizeArabic(g) === wanted);
    return key ? CUIT_GOVERNORATES[key] : null;
}

/** "الاثنين 28 ديسمبر 2026" -> "2026-12-28" */
function parseArabicDate(text) {
    const t = normalizeArabic(text);
    const iso = t.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
    if (iso) return iso[0];
    const m = t.match(/(\d{1,2})\s+(\S+)\s+(20\d{2})/);
    const month = m ? ARABIC_MONTHS.indexOf(m[2]) : -1;
    return month < 0 ? null : `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** The earliest option strictly after `after` (ISO date), from [{ value, text }]. */
function earliestAppointment(options, after = '') {
    return (
        options
            .map((o) => ({ ...o, date: parseArabicDate(o.text) }))
            .filter((o) => o.value && o.date && o.date > after)
            .sort((a, b) => a.date.localeCompare(b.date))[0] || null
    );
}

/**
 * Every applicant is registered with this address and governorate, whatever the student's profile says:
 * profiles often have no address, and the site refuses to finish the registration without one.
 */
const FIXED_ADDRESS = 'القاهرة';
const FIXED_GOVERNORATE = 'القاهرة';

/** Cleans a student's data for the site; `errors` lists, in Arabic, what the admin must fix first. */
function prepareApplicant(data) {
    const name = String(data.fullNameEnglish || '').replace(/[^a-zA-Z\s]/g, ' ').replace(/\s+/g, ' ').trim()
        .split(' ').slice(0, 4).join(' ');
    let phone = digitsOnly(data.phone);
    if (/^201[0125]\d{8}$/.test(phone)) phone = phone.slice(1);
    const ssn = digitsOnly(data.nationalID);
    const applicant = {
        name,
        phone,
        ssn,
        birthDate: birthDateFromNationalId(ssn),
        address: FIXED_ADDRESS,
        govId: governorateId(FIXED_GOVERNORATE)
    };
    const errors = [];
    if (name.split(' ').length < 3) errors.push('الاسم بالإنجليزي لازم يكون ثلاثي أو رباعي');
    if (!applicant.birthDate) errors.push('الرقم القومي غير صحيح');
    if (!/^01[0125]\d{8}$/.test(phone)) errors.push('رقم الموبايل غير صحيح');
    return { applicant, errors };
}

/** Our form's choice ("إختبار فقط (بالغة الإنجليزية)") to the site's language option. */
const examLanguageLabel = (choice) => (/نجليز|english/i.test(String(choice || '')) ? 'الإنجليزية' : 'العربية');

/** The site's service types: a first application, or a retake of some modules. */
const SERVICE_TYPES = { exam: 'اختبار فقط', retake: 'اعاده اختبار' };

/**
 * The modules a request asks for: every exam for a first application (no retake list),
 * or the retake's own modules. `errors` is non-empty when a retake list is unusable.
 */
function requestModules(retakeModules) {
    if (retakeModules == null) return { retake: false, modules: [...CUIT_EXAMS], errors: [] };
    const wanted = Array.isArray(retakeModules) ? retakeModules.map(String) : [];
    const modules = CUIT_EXAMS.filter((exam) => wanted.includes(exam));
    const errors = [];
    if (!modules.length) errors.push('مفيش مواد إعادة محفوظة للطالب');
    if (modules.length !== wanted.length) errors.push('فيه مادة إعادة مش معروفة');
    return { retake: true, modules, errors };
}

/** The request id in a site link such as /applicant/request/15381 or /request-appointments/15381. */
function siteRequestIdFrom(text) {
    const m = String(text || '').match(/\/(?:applicant\/request|request-appointments|applicant\/confirm-request)\/(\d+)/);
    return m ? m[1] : '';
}

/**
 * What to do with the student's existing requests on the site before adding one.
 * rows: [{ id, type, canBook, pay }] where canBook means the site still offers "حجز موعد" and pay is its fees page.
 * ownAccount: the student made the account themself, so a booked request of theirs is finished, not refused.
 * Returns { resumeId } to finish an unbooked request of the same type, { add: true }, or { error }.
 */
function planNewRequest(rows, retake, ownAccount = false) {
    const wanted = normalizeArabic(retake ? SERVICE_TYPES.retake : SERVICE_TYPES.exam);
    const sameType = (rows || []).filter((r) => normalizeArabic(r.type) === wanted);
    const open = sameType.find((r) => r.canBook);
    if (open) return { resumeId: open.id };
    // The student started this one alone: carry on from their newest request that is still waiting for payment.
    if (ownAccount) {
        const started = sameType.filter((r) => r.pay).sort((a, b) => Number(b.id) - Number(a.id))[0];
        if (started) return { resumeId: started.id };
    }
    if (!retake && sameType.length) {
        return { error: 'الطالب عنده طلب "اختبار فقط" على موقع التحول الرقمي بالفعل، فلم أضف طلبًا تانيًا.' };
    }
    return { add: true };
}

/**
 * Reads a DNS-over-HTTPS answer for a domain's MX records. Only a clear "no such domain" (3) or "no mail records"
 * counts as no; a failed lookup must not discard a good mailbox.
 */
const hasMailRecords = (answer) => {
    if (answer?.Status === 3) return false;
    if (answer?.Status === 0) return (answer.Answer || []).some((r) => r.type === 15);
    return true;
};

/** The visible text of an HTML email; styles go first because a colour like #333333 looks like a 6-digit code. */
const htmlToText = (html) =>
    String(html || '')
        .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&#?\w+;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

/** The site refuses a second account for the same national ID ("هذا الرقم القومي ... مستخدم بالفعل"). */
const isAlreadyRegistered = (siteMessage) => /الرقم القومي[^.]*مستخدم بالفعل/.test(normalizeArabic(siteMessage));

/** The site already has an account under this email, as its verify page would say when asked to register it again. */
const isEmailTaken = (siteMessage) =>
    /(البريد|الايميل)[^.]*(مستخدم|مسجل|موجود)/.test(normalizeArabic(siteMessage)) || /email[^.]*(taken|registered|exists)/i.test(String(siteMessage || ''));

/** A 7-13 digit number that the page itself labels as the payment code; '' when there is none. */
function findPaymentCode(text) {
    const m = normalizeArabic(text).match(
        /(?:كود الدفع|رقم الدفع|كود فوري|رقم فوري|الكود المرجعي|الرقم المرجعي|رقم العمليه|fawry code|reference number)[^\d\n]{0,40}(\d{7,13})(?!\d)/i
    );
    return m ? m[1] : '';
}

/** The exam dates already booked, from the text of the request's fees page. */
function bookedDates(text) {
    const matches = normalizeArabic(text).matchAll(/موعد اختبار[^\d]{0,80}(\d{1,2} \S+ 20\d{2})/g);
    return [...matches].map((m) => parseArabicDate(m[1])).filter(Boolean);
}

/** When a Fawry code runs out, from its page's "Code will expire after 8 Hour(s)"; 8 hours when it says nothing. */
function fawryExpiry(text, now = Date.now()) {
    const m = String(text || '').match(/(\d+)\s*(minute|hour|day)/i);
    const unit = { minute: 60000, hour: 3600000, day: 86400000 }[m ? m[2].toLowerCase() : 'hour'];
    return new Date(now + (m ? Number(m[1]) : 8) * unit).toISOString();
}

module.exports = {
    bookedDates, fawryExpiry,
    findPaymentCode, isAlreadyRegistered, isEmailTaken, hasMailRecords, htmlToText, SERVICE_TYPES, requestModules, siteRequestIdFrom, planNewRequest,
    CUIT_EXAMS, FIXED_ADDRESS, FIXED_GOVERNORATE, normalizeArabic, birthDateFromNationalId, governorateId, parseArabicDate,
    earliestAppointment, prepareApplicant, examLanguageLabel
};
