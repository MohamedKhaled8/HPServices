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
        // The site accepts letters and digits only.
        address: String(data.address || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(),
        govId: governorateId(data.governorate)
    };
    const errors = [];
    if (name.split(' ').length < 3) errors.push('الاسم بالإنجليزي لازم يكون ثلاثي أو رباعي');
    if (!applicant.birthDate) errors.push('الرقم القومي غير صحيح');
    if (!/^01[0125]\d{8}$/.test(phone)) errors.push('رقم الموبايل غير صحيح');
    if (!applicant.address) errors.push('العنوان ناقص');
    if (!applicant.govId) errors.push(`محافظة السكن ناقصة أو غير موجودة في الموقع (${data.governorate || 'فارغة'})`);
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
 * rows: [{ id, type, canBook }] where canBook means the site still offers "حجز موعد".
 * Returns { resumeId } to finish an unbooked request of the same type, { add: true }, or { error }.
 */
function planNewRequest(rows, retake) {
    const wanted = normalizeArabic(retake ? SERVICE_TYPES.retake : SERVICE_TYPES.exam);
    const sameType = (rows || []).filter((r) => normalizeArabic(r.type) === wanted);
    const open = sameType.find((r) => r.canBook);
    if (open) return { resumeId: open.id };
    if (!retake && sameType.length) {
        return { error: 'الطالب عنده طلب "اختبار فقط" على موقع التحول الرقمي بالفعل، فلم أضف طلبًا تانيًا.' };
    }
    return { add: true };
}

/** A 7-13 digit number that the page itself labels as the payment code; '' when there is none. */
function findPaymentCode(text) {
    const m = normalizeArabic(text).match(
        /(?:كود الدفع|رقم الدفع|كود فوري|رقم فوري|الكود المرجعي|الرقم المرجعي|رقم العمليه|fawry code|reference number)[^\d\n]{0,40}(\d{7,13})(?!\d)/i
    );
    return m ? m[1] : '';
}

module.exports = {
    findPaymentCode, SERVICE_TYPES, requestModules, siteRequestIdFrom, planNewRequest,
    CUIT_EXAMS, normalizeArabic, birthDateFromNationalId, governorateId, parseArabicDate,
    earliestAppointment, prepareApplicant, examLanguageLabel
};
