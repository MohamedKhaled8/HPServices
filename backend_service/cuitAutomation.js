// Digital transformation on the new site (cuit.scu.eg). The old eksc.usc.edu.eg automation stays in server.js.
// The work is split into steps so the dashboard saves the mailbox and the access code before the next step runs:
//   mailbox -> register -> book ... (the center approves) ... -> payment

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const core = require('./cuitCore');

const SITE = (process.env.CUIT_SITE_URL || 'https://cuit.scu.eg').replace(/\/$/, '');
const MAIL_API = 'https://api.mail.tm';
const SADAT_UNIVERSITY_ID = '30';
const CENTER_NAME = 'مركز نظم وتكنولوجيا المعلومات';

/** An error whose message is written for the admin. */
class CuitError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- mailbox (mail.tm) ----------

async function mailApi(pathname, { method = 'GET', body, token } = {}) {
    const res = await fetch(MAIL_API + pathname, {
        method,
        headers: {
            accept: 'application/json',
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...(token ? { authorization: `Bearer ${token}` } : {})
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000)
    }).catch(() => {
        throw new CuitError('خدمة الإيميل لا ترد حاليًا. جرّب بعد دقائق.');
    });
    if (!res.ok) throw new CuitError(`خدمة الإيميل رفضت الطلب (${res.status}). جرّب بعد دقائق.`);
    const json = await res.json();
    return Array.isArray(json) ? json : json['hydra:member'] || json;
}

async function createMailbox() {
    const domains = (await mailApi('/domains')).filter((d) => d.isActive !== false && /\.com$/i.test(d.domain));
    if (!domains.length) throw new CuitError('خدمة الإيميل لا توفر دومين ‎.com حاليًا.');
    // Letters and digits only: addresses with dots could be created but not opened.
    const address = `st${crypto.randomBytes(5).toString('hex')}@${domains[0].domain}`;
    const password = crypto.randomBytes(12).toString('hex');
    const account = await mailApi('/accounts', { method: 'POST', body: { address, password } });
    await mailApi('/token', { method: 'POST', body: { address: account.address, password } });
    return { email: account.address, mailPassword: password };
}

async function openMailbox({ email, mailPassword }) {
    const { token } = await mailApi('/token', { method: 'POST', body: { address: email, password: mailPassword } });
    const ids = async () => (await mailApi('/messages', { token })).map((m) => m.id);
    const seen = new Set(await ids());
    return {
        async waitForCode(timeoutMs = 120000) {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
                for (const id of await ids()) {
                    if (seen.has(id)) continue;
                    seen.add(id);
                    const message = await mailApi(`/messages/${id}`, { token });
                    const code = String(message.text || '').match(/\b\d{6}\b/);
                    if (code) return code[0];
                }
                await sleep(3000);
            }
            throw new CuitError('رمز التحقق لم يصل خلال دقيقتين. جرّب مرة أخرى.');
        }
    };
}

// ---------- page helpers ----------

async function withPage(task) {
    const browser = await chromium.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
    });
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
    page.setDefaultTimeout(30000);
    page.setDefaultNavigationTimeout(60000);
    // The login page opens a guide video that covers the form.
    await page.addInitScript(() =>
        document.addEventListener('DOMContentLoaded', () => {
            const style = document.createElement('style');
            style.textContent = '#guideVideoModal { display: none !important; }';
            document.head.appendChild(style);
        })
    );
    try {
        return await task(page);
    } catch (error) {
        await snapshot(page, 'error');
        throw error;
    } finally {
        await browser.close().catch(() => {});
    }
}

/** Local debugging only: keeps each page's HTML when CUIT_DEBUG_DIR is set. The pages hold personal data. */
async function snapshot(page, name) {
    const dir = process.env.CUIT_DEBUG_DIR;
    if (!dir) return;
    try {
        fs.writeFileSync(path.join(dir, `cuit-${Date.now()}-${name}.html`), await page.content());
    } catch (e) {
        console.warn('[CUIT] snapshot failed:', e.message);
    }
}

async function open(page, pathname) {
    await page.goto(SITE + pathname, { waitUntil: 'domcontentloaded' }).catch(() => {
        throw new CuitError('موقع التحول الرقمي لا يفتح حاليًا. جرّب بعد دقائق.');
    });
}

/** Clicks and waits for the page that follows. */
async function submit(page, locator) {
    await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}),
        locator.click()
    ]);
    await page.waitForLoadState('load').catch(() => {});
}

async function siteErrors(page) {
    const texts = await page
        .locator('.alert-danger:visible, .invalid-feedback:visible, .text-danger:visible, .swal2-popup:visible')
        .allInnerTexts();
    return [...new Set(texts.map((t) => t.replace(/\s+/g, ' ').trim()).filter((t) => t.length > 3 && !t.includes('الاحتفاظ بكود الدخول')))].join(' — ').slice(0, 300);
}

/** Selects an option by its visible text. */
async function chooseOption(page, selector, wanted, label) {
    const target = core.normalizeArabic(wanted);
    const options = await page
        .locator(`${selector} option`)
        .evaluateAll((els) => els.map((o) => ({ value: o.value, text: o.textContent || '' })));
    const hit = options.find((o) => o.value && core.normalizeArabic(o.text) === target);
    if (!hit) throw new CuitError(`لم أجد اختيار "${label}" (${wanted}) في موقع التحول الرقمي.`);
    await page.selectOption(selector, hit.value);
}

// ---------- steps ----------

async function fillRegistration(page, applicant) {
    await page.fill('#name', applicant.name);
    await page.fill('#address', applicant.address);
    await page.fill('#phone', applicant.phone);
    await page.fill('#ssn', applicant.ssn);
    await page.fill('#confirm_national_id', applicant.ssn);
    await page.fill('#birth_date', applicant.birthDate);
    await page.selectOption('#gov_id', applicant.govId, { force: true });
    await page.check('#IsTeachingMember');
    // The menu moves while it opens, so a mouse click can miss; the site only listens for the item's click event.
    await page.locator(`#org-select-group .dropdown-item[data-value="${SADAT_UNIVERSITY_ID}"]`).dispatchEvent('click');
    if ((await page.inputValue('#selectedOrg')) !== SADAT_UNIVERSITY_ID) {
        throw new CuitError('لم يتم اختيار جامعة مدينة السادات في نموذج التسجيل.');
    }
}

async function register(data) {
    const { applicant, errors } = core.prepareApplicant(data);
    if (errors.length) throw new CuitError(errors.join('، '));
    const mailbox = await openMailbox(data);

    return withPage(async (page) => {
        await open(page, '/applicant/verify');
        await page.fill('#email', data.email);
        await submit(page, page.locator('form[action*="/applicant/verify/send"] button[type="submit"]'));
        // A retry with an email that was already verified goes straight to the data form, with no code.
        if (!(await page.locator('#applicantForm').count())) {
            if (!(await page.locator('#code').count())) {
                throw new CuitError(`الموقع لم يرسل رمز التحقق: ${(await siteErrors(page)) || 'بدون سبب'}`);
            }
            await page.fill('#code', await mailbox.waitForCode());
            await submit(page, page.locator('button:has-text("تحقق من الرمز")').first());
            if (!(await page.locator('#applicantForm').count())) {
                throw new CuitError(`الموقع لم يقبل رمز التحقق: ${(await siteErrors(page)) || 'بدون سبب'}`);
            }
        }

        const accessCode = (await page.inputValue('#access_code')).trim();
        if (!accessCode) throw new CuitError('كود الدخول لم يظهر في الموقع.');
        await fillRegistration(page, applicant);
        await snapshot(page, 'register-filled');
        await submit(page, page.locator('#applicantForm button[type="submit"]'));
        await snapshot(page, 'after-register');
        if (page.url().includes('/applicant/register')) {
            throw new CuitError(`الموقع رفض بيانات الطالب: ${(await siteErrors(page)) || 'بدون سبب'}`);
        }
        return { accessCode };
    });
}

async function login(page, { email, accessCode }) {
    if (!email || !accessCode) throw new CuitError('كود الدخول غير محفوظ لهذا الطالب.');
    await open(page, '/applicant/login');
    await page.fill('input[name="identifier"]', email);
    await page.fill('input[name="access_code"]', accessCode);
    await submit(page, page.locator('form[action*="/applicant/login"] button[type="submit"]'));
    if (page.url().includes('/applicant/login')) {
        throw new CuitError(`الموقع رفض تسجيل الدخول: ${(await siteErrors(page)) || 'بدون سبب'}`);
    }
    await snapshot(page, 'after-login');
}

const pageText = async (page) => core.normalizeArabic(await page.locator('body').innerText());

async function addRequest(page, examLanguage) {
    await page.locator('a, button').filter({ hasText: /إضاف[هة] طلب/ }).first().click();
    const agree = page.locator('a:visible, button:visible').filter({ hasText: 'انتقل لإضافة الطلب' }).first();
    await agree.waitFor();
    await page.locator('input[type="checkbox"]:visible').first().check();
    await submit(page, agree);
    await snapshot(page, 'request-form');

    await chooseOption(page, '#cen_id', CENTER_NAME, 'المركز');
    await chooseOption(page, '#test_status_id', 'منح', 'الغرض من الشهادة');
    await chooseOption(page, '#test_type_id', 'اختبار فقط', 'نوع الخدمة');
    await chooseOption(page, '#language', core.examLanguageLabel(examLanguage), 'اللغة');
    await chooseOption(page, '#test_num_id', String(core.CUIT_EXAMS.length), 'عدد الاختبارات');
    // The site ticks and locks the mandatory exams itself, so only the electives are left to tick.
    for (const exam of core.CUIT_EXAMS) {
        const id = await page.locator('label[for^="module_"]').filter({ hasText: exam }).first().getAttribute('for').catch(() => null);
        if (!id) throw new CuitError(`لم أجد اختبار "${exam}" في موقع التحول الرقمي.`);
        const box = page.locator(`#${id}`);
        if (!(await box.isChecked())) await box.check();
    }
    const ticked = await page.locator('input[id^="module_"]:checked').count();
    if (ticked !== core.CUIT_EXAMS.length || !(await page.isChecked('#first_time_radio'))) {
        throw new CuitError(`اختيارات الطلب لم تكتمل (${ticked} اختبارات)، فلم أحفظه.`);
    }
    await snapshot(page, 'request-filled');
    await submit(page, page.locator('#request-form button[type="submit"]'));
    await snapshot(page, 'after-request');
}

/** Picks the earliest dates. The site either pairs day two with day one by itself or offers a second dropdown. */
async function pickAppointments(page) {
    const dates = [];
    for (const select of await page.locator('select[name="request_appointments[]"]').all()) {
        const options = await select.locator('option').evaluateAll((els) =>
            els
                .filter((o) => !o.disabled && o.dataset.pairId !== '')
                .map((o) => ({ value: o.value, text: o.textContent || '', pair: o.dataset.pairDate || '' }))
        );
        const pick = core.earliestAppointment(options, dates[dates.length - 1] || '');
        if (!pick) throw new CuitError(`لا يوجد ميعاد متاح لليوم ${dates.length ? 'الثاني' : 'الأول'}.`);
        await select.selectOption(pick.value);
        dates.push(pick.date);
        const pairDate = core.parseArabicDate(pick.pair);
        if (pairDate) dates.push(pairDate);
    }
    const chosen = await page
        .locator('[name="request_appointments[]"]')
        .evaluateAll((els) => els.filter((e) => e.value).length);
    if (dates.length !== 2 || chosen !== 2) {
        throw new CuitError(`صفحة المواعيد عرضت ${dates.length} ميعاد بدل 2، فلم أحجز شيئًا.`);
    }
    await snapshot(page, 'appointments');
    await submit(page, page.locator('button:visible').filter({ hasText: 'تأكيد وحفظ المواعيد' }).first());
    await snapshot(page, 'after-appointments');
    if (page.url().includes('request-appo')) {
        throw new CuitError(`الموقع لم يحفظ المواعيد: ${(await siteErrors(page)) || 'بدون سبب'}`);
    }
    return dates;
}

async function book(data) {
    return withPage(async (page) => {
        await login(page, data);
        const isEmpty = (await pageText(page)).includes('لا يوجد طلبات');
        if (isEmpty) {
            await addRequest(page, data.examLanguage);
        } else {
            // A request already exists, so never add a second one; only finish its appointments when they are missing.
            if (!(await page.locator('table tbody a[href*="/applicant/request/"]').count())) {
                throw new CuitError('صفحة "طلباتي" ظهرت بشكل غير متوقع، فلم أضف طلبًا.');
            }
            const pending = page.locator('table tbody a[href*="/request-appointments/"]').first();
            if (!(await pending.count())) return { appointments: [], alreadyBooked: true };
            await page.goto(await pending.getAttribute('href'), { waitUntil: 'load' });
        }
        if (!page.url().includes('request-appo')) {
            throw new CuitError(`الموقع لم يفتح صفحة المواعيد: ${(await siteErrors(page)) || 'بدون سبب'}`);
        }
        return { appointments: await pickAppointments(page) };
    });
}

/** Read only: reports the payment code when the page labels one, and never presses a button. */
async function payment(data) {
    return withPage(async (page) => {
        await login(page, data);
        const row = page.locator('table tbody tr').first();
        if (!(await row.count())) throw new CuitError('لا يوجد طلب لهذا الطالب على موقع التحول الرقمي.');
        // Columns end with: ..., request status, actions.
        const siteStatus = (await row.locator('td').nth(-2).innerText()).replace(/\s+/g, ' ').trim();
        const payLink = row.locator('a[href*="/applicant/confirm-request/"]').first();
        if (await payLink.count()) {
            await page.goto(await payLink.getAttribute('href'), { waitUntil: 'load' });
            await snapshot(page, 'payment');
        }
        const paymentCode = core.findPaymentCode(await page.locator('body').innerText());
        return { paymentCode, siteStatus };
    });
}

const STEPS = { mailbox: createMailbox, register, book, payment };

/** Whether this server can reach the two sites the automation needs. */
async function checkReachable() {
    const status = (url) =>
        fetch(url, { signal: AbortSignal.timeout(20000) }).then((r) => r.status, (e) => e.cause?.code || e.name);
    const [site, mail] = await Promise.all([status(`${SITE}/applicant/login`), status(`${MAIL_API}/domains`)]);
    return { site, mail };
}

/** One browser at a time: the Space is small, and students must not be submitted in parallel. */
let queue = Promise.resolve();
function runCuitStep(step, data) {
    const run = queue.then(() => STEPS[step](data || {}));
    queue = run.catch(() => {});
    return run;
}

module.exports = { checkReachable, runCuitStep, isCuitStep: (s) => Object.hasOwn(STEPS, s), CuitError, fillRegistration };
