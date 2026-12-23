// Digital transformation on the new site (cuit.scu.eg). The old eksc.usc.edu.eg automation stays in server.js.
// The work is split into steps so the dashboard saves the mailbox and the access code before the next step runs:
//   mailbox -> register (or, with an email the admin types, startEmail -> finishEmail) -> request -> book ... (the center approves) ... -> payment
// A student who already has an account (an earlier request, or a module retake) skips mailbox and register.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const core = require('./cuitCore');

const SITE = (process.env.CUIT_SITE_URL || 'https://cuit.scu.eg').replace(/\/$/, '');
const MAIL_API = 'https://api.mail.tm';
const BACKUP_MAIL_API = 'https://api.guerrillamail.com/ajax.php';
const BACKUP_MAIL_DOMAIN = 'guerrillamail.com';
const SADAT_UNIVERSITY_ID = '30';
const CENTER_NAME = 'مركز نظم وتكنولوجيا المعلومات';

/** An error whose message is written for the admin. */
class CuitError extends Error {}

/** The site opened its login page but did not accept the email and code. */
class LoginRefused extends CuitError {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- mailbox (mail.tm, or Guerrilla Mail while mail.tm has no working .com domain) ----------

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

/** Guerrilla Mail has no password: a session reads whatever address it is set to. */
async function backupMailApi(f, params = {}) {
    const res = await fetch(`${BACKUP_MAIL_API}?${new URLSearchParams({ f, ...params })}`, {
        signal: AbortSignal.timeout(20000)
    }).catch(() => null);
    if (!res?.ok) throw new CuitError('خدمة الإيميل الاحتياطية لا ترد حاليًا. جرّب بعد دقائق.');
    return res.json();
}

/** The exam site refuses an address whose domain no longer exists. mail.tm can keep listing such a domain. */
async function domainReceivesMail(domain) {
    // Asked over HTTPS because Node's own DNS client is not available on every machine this runs on.
    const answer = await fetch(`https://dns.google/resolve?type=MX&name=${encodeURIComponent(domain)}`, {
        signal: AbortSignal.timeout(10000)
    }).then((r) => (r.ok ? r.json() : null), () => null).catch(() => null);
    return core.hasMailRecords(answer);
}

/** Returns the student's saved mailbox while it still works, otherwise a new one. */
async function createMailbox({ email, mailPassword } = {}) {
    if (email && mailPassword && (await domainReceivesMail(email.split('@')[1]))) return { email, mailPassword };
    // Letters and digits only: addresses with dots could be created but not opened.
    const user = `st${crypto.randomBytes(5).toString('hex')}`;
    const listed = await mailApi('/domains').catch(() => []);
    let domain = '';
    for (const d of listed) {
        if (d.isActive !== false && /\.com$/i.test(d.domain) && (await domainReceivesMail(d.domain))) {
            domain = d.domain;
            break;
        }
    }
    if (!domain) {
        await backupMailApi('set_email_user', { email_user: user, lang: 'en' });
        return { email: `${user}@${BACKUP_MAIL_DOMAIN}`, mailPassword: 'none' };
    }
    const address = `${user}@${domain}`;
    const password = crypto.randomBytes(12).toString('hex');
    const account = await mailApi('/accounts', { method: 'POST', body: { address, password } });
    await mailApi('/token', { method: 'POST', body: { address: account.address, password } });
    return { email: account.address, mailPassword: password };
}

/** `ids` lists the inbox; `text` returns one message as plain text. */
async function connectMailbox({ email, mailPassword }) {
    const [user, domain] = email.split('@');
    if (domain === BACKUP_MAIL_DOMAIN) {
        const { sid_token } = await backupMailApi('set_email_user', { email_user: user, lang: 'en' });
        return {
            ids: async () => ((await backupMailApi('check_email', { seq: 0, sid_token })).list || []).map((m) => m.mail_id),
            text: async (id) => core.htmlToText((await backupMailApi('fetch_email', { email_id: id, sid_token })).mail_body)
        };
    }
    const { token } = await mailApi('/token', { method: 'POST', body: { address: email, password: mailPassword } });
    return {
        ids: async () => (await mailApi('/messages', { token })).map((m) => m.id),
        text: async (id) => String((await mailApi(`/messages/${id}`, { token })).text || '')
    };
}

async function openMailbox(account) {
    const { ids, text } = await connectMailbox(account);
    const seen = new Set(await ids());
    return {
        async waitForCode(timeoutMs = 120000) {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
                for (const id of await ids()) {
                    if (seen.has(id)) continue;
                    seen.add(id);
                    const code = (await text(id)).match(/\b\d{6}\b/);
                    if (code) return code[0];
                }
                await sleep(3000);
            }
            throw new CuitError('رمز التحقق لم يصل خلال دقيقتين. جرّب مرة أخرى.');
        }
    };
}

// ---------- page helpers ----------

async function openBrowserPage() {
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
    return { browser, page };
}

async function withPage(task) {
    const { browser, page } = await openBrowserPage();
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

/**
 * Codes sent with a registration, by email. If the site made the account but our reply never reached the
 * dashboard, a retry logs in with this code instead of registering again, which the site would refuse.
 */
const submittedCodes = new Map();

/** The access code of an account this server already made for the email, or '' when there is none. */
async function codeSentBefore(email) {
    const sentCode = submittedCodes.get(email);
    if (!sentCode) return '';
    return withPage((page) => login(page, { email, accessCode: sentCode })).then(
        () => sentCode,
        (error) => {
            if (error instanceof LoginRefused) return '';
            throw error;
        }
    );
}

/** Gives the site an email to register. The page then shows the box for the emailed code, or the data form. */
async function sendVerification(page, email) {
    await open(page, '/applicant/verify');
    await page.fill('#email', email);
    await submit(page, page.locator('form[action*="/applicant/verify/send"] button[type="submit"]'));
}

async function enterVerificationCode(page, code) {
    await page.fill('#code', code);
    await submit(page, page.locator('button:has-text("تحقق من الرمز")').first());
    if (!(await page.locator('#applicantForm').count())) {
        throw new CuitError(`الموقع لم يقبل رمز التحقق: ${(await siteErrors(page)) || 'بدون سبب'}`);
    }
}

/** Fills the open data form and sends it; returns the account's access code. */
async function submitRegistration(page, email, applicant) {
    const accessCode = (await page.inputValue('#access_code')).trim();
    if (!accessCode) throw new CuitError('كود الدخول لم يظهر في الموقع.');
    await fillRegistration(page, applicant);
    await snapshot(page, 'register-filled');
    submittedCodes.set(email, accessCode);
    await submit(page, page.locator('#applicantForm button[type="submit"]'));
    await snapshot(page, 'after-register');
    if (page.url().includes('/applicant/register')) {
        const reason = await siteErrors(page);
        // With no reason shown, the account may still have been made, so its code is kept for the retry.
        if (reason) submittedCodes.delete(email);
        if (core.isAlreadyRegistered(reason)) {
            throw new CuitError(
                'الطالب ده عنده حساب قديم على موقع الجامعة، والموقع بيرفض حساب تاني بنفس الرقم القومي. اضغط زرار "إيميل جديد" واكتب إيميله القديم والباسورد. لو ناسي الباسورد سيبه فاضي، والموقع هيبعت له رابط على إيميله.'
            );
        }
        throw new CuitError(`الموقع رفض بيانات الطالب: ${reason || 'بدون سبب'}`);
    }
    return { accessCode };
}

function requireApplicant(data) {
    const { applicant, errors } = core.prepareApplicant(data);
    if (errors.length) throw new CuitError(errors.join('، '));
    return applicant;
}

async function register(data) {
    const applicant = requireApplicant(data);
    const accessCode = await codeSentBefore(data.email);
    if (accessCode) return { accessCode };
    const mailbox = await openMailbox(data);

    return withPage(async (page) => {
        await sendVerification(page, data.email);
        // A retry with an email that was already verified goes straight to the data form, with no code.
        if (!(await page.locator('#applicantForm').count())) {
            if (!(await page.locator('#code').count())) {
                throw new CuitError(`الموقع لم يرسل رمز التحقق: ${(await siteErrors(page)) || 'بدون سبب'}`);
            }
            await enterVerificationCode(page, await mailbox.waitForCode());
        }
        return submitRegistration(page, data.email, applicant);
    });
}

/**
 * Registration with an email whose inbox we cannot read: its page stays open until the admin types the code
 * the student received. Kept by email, for a limited time, and only a few at once because the server is small.
 */
const waitingPages = new Map();
const WAITING_LIMIT = 3;
const WAITING_MS = 10 * 60000;

async function closeWaiting(email) {
    const waiting = waitingPages.get(email);
    if (!waiting) return;
    waitingPages.delete(email);
    clearTimeout(waiting.timer);
    await waiting.browser.close().catch(() => {});
}

/** The site emails a link for a new access code to the address the student registered with. */
async function sendResetLink(page, email) {
    await open(page, '/forgot-access-code');
    await page.fill('input[name="email"]', email);
    await submit(page, page.locator('form[action*="/forgot-access-code"] button[type="submit"]'));
    await snapshot(page, 'after-reset');
    const problem = await siteErrors(page);
    if (problem) throw new CuitError(`الموقع لم يرسل رابط كود الدخول: ${problem}`);
    return { resetSent: true };
}

/**
 * Step: an email given without its access code. Returns { needsCode } for a new email, { resetSent } for one that
 * already has an account, or { accessCode } when the site needed no code.
 */
async function startEmail(data) {
    const applicant = requireApplicant(data);
    const { email } = data;
    const accessCode = await codeSentBefore(email);
    if (accessCode) return { accessCode };
    await closeWaiting(email);
    if (waitingPages.size >= WAITING_LIMIT) {
        throw new CuitError('فيه 3 طلاب مستنيين رمز التحقق دلوقتي. خلّص واحد منهم الأول، أو جرّب بعد 10 دقايق.');
    }
    const { browser, page } = await openBrowserPage();
    let keep = false;
    try {
        await sendVerification(page, email);
        await snapshot(page, 'verify-email');
        if (await page.locator('#applicantForm').count()) return await submitRegistration(page, email, applicant);
        if (await page.locator('#code').count()) {
            keep = true;
            const timer = setTimeout(() => closeWaiting(email), WAITING_MS);
            waitingPages.set(email, { browser, page, timer });
            return { needsCode: true };
        }
        const reason = await siteErrors(page);
        if (core.isEmailTaken(reason) || page.url().includes('/applicant/login')) return await sendResetLink(page, email);
        throw new CuitError(`الموقع لم يقبل الإيميل: ${reason || 'بدون سبب'}`);
    } finally {
        if (!keep) await browser.close().catch(() => {});
    }
}

/** Step: finishes startEmail's registration with the code from the student's inbox. A wrong code can be typed again. */
async function finishEmail(data) {
    const applicant = requireApplicant(data);
    const accessCode = await codeSentBefore(data.email);
    if (accessCode) return { accessCode };
    const waiting = waitingPages.get(data.email);
    if (!waiting) throw new CuitError('وقت رمز التحقق خلص. ابدأ من الأول، والموقع هيبعت رمز جديد.');
    await enterVerificationCode(waiting.page, String(data.code || '').trim());
    try {
        return await submitRegistration(waiting.page, data.email, applicant);
    } finally {
        await closeWaiting(data.email);
    }
}

async function login(page, { email, accessCode, ownAccount }) {
    if (!email || !accessCode) throw new CuitError('كود الدخول غير محفوظ لهذا الطالب.');
    await open(page, '/applicant/login');
    await page.fill('input[name="identifier"]', email);
    await page.fill('input[name="access_code"]', accessCode);
    await submit(page, page.locator('form[action*="/applicant/login"] button[type="submit"]'));
    if (page.url().includes('/applicant/login')) {
        const reason = (await siteErrors(page)) || 'بدون سبب';
        throw new LoginRefused(
            ownAccount
                ? `الإيميل أو الباسورد المكتوبين مش شغالين على المنصة (${reason}). راجعهم مع الطالب، واكتبهم من زرار "إيميل جديد"، وجرّب تاني.`
                : `الموقع رفض تسجيل الدخول: ${reason}`
        );
    }
    await snapshot(page, 'after-login');
}

/** The student's requests on "طلباتي": the site id, the service type, the status, and the links it offers. */
async function openRequests(page) {
    await open(page, '/applicant/requests');
    if (!(await page.locator('a, button').filter({ hasText: /إضاف[هة] طلب/ }).count())) {
        throw new CuitError(`صفحة "طلباتي" لم تفتح على موقع التحول الرقمي: ${(await siteErrors(page)) || 'بدون سبب'}`);
    }
    const rows = await page.locator('table tbody tr').evaluateAll((trs) => {
        const headers = [...document.querySelectorAll('table thead th')].map((th) => th.textContent.replace(/\s+/g, ' ').trim());
        const column = (name) => headers.findIndex((h) => h.includes(name));
        const typeColumn = column('نوع الاختبار');
        const statusColumn = column('حاله الطلب');
        const text = (cell) => (cell ? cell.textContent.replace(/\s+/g, ' ').trim() : '');
        return trs.map((tr) => {
            const cells = [...tr.querySelectorAll('td')];
            const link = (part) => tr.querySelector(`a[href*="${part}"]`)?.getAttribute('href') || '';
            return {
                view: link('/applicant/request/'),
                book: link('/request-appointments/'),
                pay: link('/applicant/confirm-request/'),
                type: text(cells[typeColumn]),
                status: text(cells[statusColumn])
            };
        });
    });
    return rows
        .filter((r) => r.view)
        .map((r) => ({ ...r, id: core.siteRequestIdFrom(r.view), canBook: Boolean(r.book) }));
}

/** Labels of the ticked module boxes. */
const checkedModules = (page) =>
    page
        .locator('input[id^="module_"]:checked')
        .evaluateAll((els) => els.map((el) => document.querySelector(`label[for="${el.id}"]`)?.textContent || ''));

/** Fills and saves a new request; returns its id on the site. */
async function addRequest(page, { examLanguage, retake, modules }) {
    await page.locator('a, button').filter({ hasText: /إضاف[هة] طلب/ }).first().click();
    const agree = page.locator('a:visible, button:visible').filter({ hasText: 'انتقل لإضافة الطلب' }).first();
    await agree.waitFor();
    await page.locator('input[type="checkbox"]:visible').first().check();
    await submit(page, agree);
    await snapshot(page, 'request-form');

    await chooseOption(page, '#cen_id', CENTER_NAME, 'المركز');
    await chooseOption(page, '#test_status_id', 'منح', 'الغرض من الشهادة');
    await chooseOption(page, '#test_type_id', retake ? core.SERVICE_TYPES.retake : core.SERVICE_TYPES.exam, 'نوع الخدمة');
    await chooseOption(page, '#language', core.examLanguageLabel(examLanguage), 'اللغة');
    await chooseOption(page, '#test_num_id', String(modules.length), 'عدد الاختبارات');
    // A first application: the site ticks and locks the mandatory exams itself. A retake: nothing is ticked yet.
    for (const exam of modules) {
        const id = await page.locator('label[for^="module_"]').filter({ hasText: exam }).first().getAttribute('for').catch(() => null);
        if (!id) throw new CuitError(`لم أجد اختبار "${exam}" في موقع التحول الرقمي.`);
        const box = page.locator(`#${id}`);
        if (!(await box.isChecked())) await box.check();
    }
    const ticked = await checkedModules(page);
    const exact = ticked.length === modules.length && modules.every((exam) => ticked.some((label) => label.includes(exam)));
    if (!exact || !(await page.isChecked('#first_time_radio'))) {
        throw new CuitError(`اختيارات الطلب لم تطابق المطلوب (${ticked.length} من ${modules.length} اختبارات)، فلم أحفظه.`);
    }
    await snapshot(page, 'request-filled');
    await submit(page, page.locator('#request-form button[type="submit"]'));
    await snapshot(page, 'after-request');
    const siteRequestId =
        core.siteRequestIdFrom(page.url()) || (await page.locator('input[name="request_id"]').first().inputValue().catch(() => ''));
    if (!siteRequestId) {
        throw new CuitError(`الموقع لم يحفظ الطلب: ${(await siteErrors(page)) || 'بدون سبب'}`);
    }
    return siteRequestId;
}

/**
 * Picks the earliest dates. The site either pairs day two with day one by itself or offers a second dropdown.
 * `expectedDays` is 2 for all seven exams; 0 accepts whatever days the site asks for (a retake).
 */
async function pickAppointments(page, expectedDays) {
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
    if (!dates.length || chosen !== dates.length || (expectedDays && dates.length !== expectedDays)) {
        throw new CuitError(`صفحة المواعيد عرضت ${dates.length} ميعاد${expectedDays ? ` بدل ${expectedDays}` : ''}، فلم أحجز شيئًا.`);
    }
    await snapshot(page, 'appointments');
    await submit(page, page.locator('button:visible').filter({ hasText: 'تأكيد وحفظ المواعيد' }).first());
    await snapshot(page, 'after-appointments');
    if (page.url().includes('request-appo')) {
        throw new CuitError(`الموقع لم يحفظ المواعيد: ${(await siteErrors(page)) || 'بدون سبب'}`);
    }
    return dates;
}

/** Adds the request, or finds an unbooked one of the same type, and returns its id on the site. */
async function placeRequest(page, data) {
    const { retake, modules, errors } = core.requestModules(data.retakeModules);
    if (errors.length) throw new CuitError(errors.join('، '));
    const plan = core.planNewRequest(await openRequests(page), retake, Boolean(data.ownAccount));
    if (plan.error) throw new CuitError(plan.error);
    if (plan.resumeId) return plan.resumeId;
    return addRequest(page, { examLanguage: data.examLanguage, retake, modules });
}

/** Step: logs in and places the request. The dashboard saves the id before it books. */
async function request(data) {
    return withPage(async (page) => {
        await login(page, data);
        return { siteRequestId: await placeRequest(page, data) };
    });
}

/** Step: books the earliest dates for the request. Without an id (an older dashboard) it places the request first. */
async function book(data) {
    return withPage(async (page) => {
        await login(page, data);
        const siteRequestId = data.siteRequestId ? String(data.siteRequestId) : await placeRequest(page, data);
        const row = (await openRequests(page)).find((r) => r.id === siteRequestId);
        if (!row) throw new CuitError('الطلب ده مش موجود على حساب الطالب في موقع التحول الرقمي.');
        if (!row.canBook) {
            if (row.pay) await page.goto(new URL(row.pay, SITE).href, { waitUntil: 'load' });
            const appointments = row.pay ? core.bookedDates(await page.locator('body').innerText()) : [];
            return { siteRequestId, appointments, alreadyBooked: true };
        }
        await page.goto(new URL(row.book, SITE).href, { waitUntil: 'load' });
        if (!page.url().includes('request-appo')) {
            throw new CuitError(`الموقع لم يفتح صفحة المواعيد: ${(await siteErrors(page)) || 'بدون سبب'}`);
        }
        const expectedDays = core.requestModules(data.retakeModules).retake ? 0 : 2;
        return { siteRequestId, appointments: await pickAppointments(page, expectedDays) };
    });
}

/**
 * From the fees page to a Fawry reference code: the site's payment gateway, then Fawry's own page.
 * It only ever chooses the reference code, which takes no money; a card page is never opened.
 */
async function issueFawryCode(page, proceed) {
    // The gateway can take over a minute, so this waits for its Fawry button to be ready rather than for the page to finish.
    await proceed.click({ noWaitAfter: true });
    const ready = "typeof checkout === 'function' && typeof FawryPay !== 'undefined' && typeof chargeRequest !== 'undefined'";
    const fawry = page.locator('input[type="image"][name$="fawrypaymentbtn"]');
    try {
        await fawry.waitFor({ timeout: 120000 });
        await page.waitForFunction(ready, undefined, { timeout: 60000 });
    } catch {
        throw new CuitError('بوابة الدفع بتاعة الجامعة بطيئة ومفتحتش. جرّب كمان شوية.');
    }
    await snapshot(page, 'gateway');
    await fawry.click();
    try {
        await page.waitForURL(/atfawry\.com/, { timeout: 60000 });
        await page.getByText('Fawry Reference Code', { exact: true }).first().click();
        const method = page.locator('#paymentSummary_paymentMethod');
        await method.waitFor();
        if ((await method.innerText()).trim() !== 'Pay by Fawry') {
            throw new CuitError('صفحة فوري اتغيّرت ومش ظاهر فيها الدفع بكود، فوقفت قبل أي تأكيد.');
        }
        const amount = (await page.locator('#paymentSummary_total').innerText()).replace(/[^\d.]/g, '');
        await page.locator('#payment-confirmation-btn').click();
        const number = page.locator('#paymentConfirmation_ReferenceNumber');
        await number.waitFor({ state: 'attached', timeout: 60000 });
        await snapshot(page, 'fawry-code');
        const paymentCode = ((await number.textContent()) || '').trim();
        if (!/^\d{7,13}$/.test(paymentCode)) throw new CuitError('فوري ما عرضش كود دفع صحيح. جرّب تاني.');
        const expiry = await page.locator('#paymentConfirmation_expirationPeriod').textContent({ timeout: 3000 }).catch(() => '');
        return { paymentCode, amount, expiresAt: core.fawryExpiry(expiry) };
    } catch (error) {
        if (error instanceof CuitError) throw error;
        console.error('[CUIT] fawry page:', error.message.split('\n')[0]);
        throw new CuitError('صفحة فوري ما كملتش. جرّب تاني كمان شوية.');
    }
}

/** Step: issues the Fawry code once the center has opened the request for payment; before that, only its status. */
async function payment(data) {
    return withPage(async (page) => {
        await login(page, data);
        const rows = await openRequests(page);
        // Older records have no saved id; their account holds a single request.
        const row = data.siteRequestId ? rows.find((r) => r.id === String(data.siteRequestId)) : rows[0];
        if (!row) throw new CuitError('لا يوجد طلب لهذا الطالب على موقع التحول الرقمي.');
        const waiting = { paymentCode: '', siteStatus: row.status };
        if (!row.pay) return waiting;
        await page.goto(new URL(row.pay, SITE).href, { waitUntil: 'load' });
        await snapshot(page, 'payment');
        const proceed = page.locator('form[action*="redirect-after-payment"] button[type="submit"]');
        if (!(await proceed.count())) return { ...waiting, paymentCode: core.findPaymentCode(await page.locator('body').innerText()) };
        return { siteStatus: row.status, ...(await issueFawryCode(page, proceed.first())) };
    });
}

const STEPS = { mailbox: createMailbox, register, startEmail, finishEmail, request, book, payment };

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

module.exports = { checkReachable, runCuitStep, openMailbox, isCuitStep: (s) => Object.hasOwn(STEPS, s), CuitError, fillRegistration };
