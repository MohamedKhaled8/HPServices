const express = require('express');
const { chromium } = require('playwright');
const admin = require('firebase-admin');
const cors = require('cors');
require('dotenv').config();

const automationCrypto = require('./automationCrypto');
automationCrypto.initFromEnv();

const { runCuitStep, isCuitStep, checkReachable, CuitError } = require('./cuitAutomation');
const { readSiteDoc } = require('./siteDocs');
const { selfHealingLocator, healingSelect, healingButton, healingInput } = require('./selfHealingSelector');

const app = express();
app.use(
    cors({
        origin: true,
        credentials: true,
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Telemetry-Client', 'X-Telemetry-Token']
    })
);
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Before the telemetry below: one video is many small requests, and each would be recorded there.
require('./videoRelay').registerVideoRelay(app);
require('./siteServer').registerSite(app);

const { registerTelemetryMiddlewareAndRoutes } = require('./telemetryEngine');
registerTelemetryMiddlewareAndRoutes(app);

/** متى يكون true: تم تهيئة Firebase Admin ويمكن التحقق من idToken + مستند admins/{uid} */
let firebaseAutomationAuthReady = false;

try {
    const saJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (saJson && String(saJson).trim().startsWith('{')) {
        admin.initializeApp({
            credential: admin.credential.cert(JSON.parse(saJson))
        });
        firebaseAutomationAuthReady = true;
        console.log('🔐 Firebase Admin: تم التهيئة — مسارات الأتمتة تتطلب Bearer idToken لمشرف.');
    } else {
        console.warn('⚠️ FIREBASE_SERVICE_ACCOUNT_JSON غير معيّن — التحقق من المشرف معطّل (مناسب للتطوير فقط).');
    }
} catch (e) {
    console.warn('⚠️ فشل تهيئة Firebase Admin:', e.message);
}

// ضمان عدم حدوث أي تعارض: إذا لم يتم تهيئة التطبيق الفعلي، يجب أن يظل العلم false دائماً
if (!admin.apps || admin.apps.length === 0) {
    firebaseAutomationAuthReady = false;
}

/**
 * يحمي POST الأتمتة: Bearer ID token من Firebase Auth + مستند admins/{uid}.isAdmin === true
 * بدون أسرار Firebase على السيرفر يُتخطّى التحقق (السلوك القديم).
 */
async function requireAutomationAdmin(req, res, next) {
    if (!firebaseAutomationAuthReady || !admin.apps || admin.apps.length === 0) {
        return next();
    }
    if (process.env.AUTOMATION_SKIP_AUTH === '1') {
        console.warn('⚠️ AUTOMATION_SKIP_AUTH=1 — تجاوز التحقق (لا تستخدم في الإنتاج)');
        return next();
    }
    const authHeader = req.headers.authorization || '';
    const m = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!m || !m[1]) {
        return res.status(401).json({
            success: false,
            error: 'غير مصرّح: أرسل Authorization: Bearer مع Firebase idToken من حساب مشرف.'
        });
    }
    try {
        const decoded = await admin.auth().verifyIdToken(m[1]);
        const snap = await readSiteDoc(admin.firestore(), `admins/${decoded.uid}`, m[1]);
        const ok = snap.exists && snap.data()?.isAdmin === true;
        if (!ok) {
            return res.status(403).json({ success: false, error: 'صلاحيات غير كافية (مشرف فقط).' });
        }
        req.automationAdminUid = decoded.uid;
        return next();
    } catch (e) {
        console.warn('🔒 رفض طلب أتمتة:', e.message);
        return res.status(401).json({ success: false, error: 'رمز الدخول غير صالح أو منتهٍ.' });
    }
}

// Health check route
app.get('/', (req, res) => {
    res.send('🤖 AI Automation Server is Live and Running!');
});

/** مفتاح RSA عام (SPKI PEM) لتشفير الحمولة في المتصفح — المفتاح الخاص على السيرفر فقط */
app.get('/api/automation-crypto-public', (req, res) => {
    if (!automationCrypto.isEnabled()) {
        return res.json({ enabled: false });
    }
    return res.json({
        enabled: true,
        v: 1,
        publicKeySpkiPem: automationCrypto.getPublicSpkiPem()
    });
});

// Initialize Firebase Admin (يجب إضافة ملف المفاتيح لاحقاً)
// admin.initializeApp({
//   credential: admin.credential.cert(require('./serviceAccountKey.json'))
// });
// const db = admin.firestore();

// Constants
const TARGET_URL = 'https://eksc.usc.edu.eg/login';
const PORTAL_LOGIN_URL = 'https://eksc.usc.edu.eg/login';
const PORTAL_REGISTER_URL = 'https://eksc.usc.edu.eg/register';
const PORTAL_FORGET_PASSWORD_URL = 'https://eksc.usc.edu.eg/forget-password';
const NEW_PORTAL_ACCOUNT_PASSWORD = 'StudentPass123!';

/** يُرسل مع كل رد من مسار التحول الرقمي حتى يعرف العميل إصدار السيرفر حتى عند الفشل */
const DT_SERVER_META_BASE = { dtApi: '2.1' };

/** يُسجَّل عند التشغيل — للتأكد أن HF يشغّل آخر ملف server.js وليس صورة Docker قديمة */
const DT_BUILD_TAG = 'ep-fawry-v4-strict-prefix-2026-10-09';

/**
 * بوابة الدفع غير مستقرة مع جلسات متوازية؛ ننفّذ طلبات الدفع بالتتابع.
 * لو ظهرت كثافة طلبات من الأدمن، تُصفّ في Queue بدل تشغيل Playwright بالتوازي.
 */
let electronicPaymentQueue = Promise.resolve();
let electronicPaymentQueueDepth = 0;

function enqueueElectronicPayment(task) {
    electronicPaymentQueueDepth += 1;
    const queuedAt = Date.now();
    const queuePosition = electronicPaymentQueueDepth;
    console.log(`[EP][QUEUE] queued | position=${queuePosition} depth=${electronicPaymentQueueDepth}`);

    const run = () => task({ queuePosition, queuedMs: Date.now() - queuedAt });
    const guardedRun = () => Promise.resolve().then(run);

    const current = electronicPaymentQueue.then(guardedRun, guardedRun);
    electronicPaymentQueue = current
        .catch(() => { })
        .finally(() => {
            electronicPaymentQueueDepth = Math.max(0, electronicPaymentQueueDepth - 1);
            console.log(`[EP][QUEUE] completed | remaining=${electronicPaymentQueueDepth}`);
        });

    return current;
}

console.log('━━━━━━━━ SERVER_JS_ACTIVE ━━━━━━━━');
console.log('buildTag=', DT_BUILD_TAG, '| إن لم يظهر هذا السطر في سجل HF فأنت لا تشغّل هذا الملف.');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

/** خطأ شائع يمنع الدخول والجلسة: gmail.coms بدل gmail.com */
function fixCommonEmailTypos(email) {
    const e = (email || '').trim();
    if (!e) return e;
    if (/\.coms$/i.test(e)) {
        const fixed = e.replace(/\.coms$/i, '.com');
        console.log('✉️ تصحيح بريد (.coms→.com):', e, '→', fixed);
        return fixed;
    }
    return e;
}

// ============================================
// Helper: normalize Arabic text for fuzzy match
// ============================================
function normalizeArabic(text = '') {
    return text
        .toString()
        .trim()
        .replace(/[إأآا]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ؤ/g, 'و')
        .replace(/ئ/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/[-–—]/g, ' ')
        .replace(/[^\u0621-\u064A0-9\s]/g, '')
        .replace(/\s+/g, ' ')
        .toLowerCase();
}

/** هل نص خيار القائمة يعادل "لم يُختر بعد" (تجنب إيجاب خاطئ لـ «إختر») */
function isSelectUnsetLabel(text) {
    const raw = (text || '').trim();
    if (!raw) return true;
    const t = normalizeArabic(raw);
    if (!t) return true;
    if (t.includes('اختر')) return true;
    if (/^select\b/i.test(raw) || /\bchoose\b/i.test(raw) || /\bpick\b/i.test(raw)) return true;
    return false;
}

/**
 * انتظار جاهزية نموذج fdtc/create (يقلل "Form elements not found" وسباق التحميل).
 */
async function waitForFdtcCreateFormReady(page, { maxMs = 28000 } = {}) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
        const ready = await page.evaluate(() => {
            const sels = document.querySelectorAll('select:not([disabled])');
            const ins = document.querySelectorAll(
                'input:not([type="hidden"]):not([type="password"]):not([type="submit"])'
            );
            return sels.length >= 1 && ins.length >= 2;
        }).catch(() => false);
        if (ready) {
            await page.waitForTimeout(200);
            return true;
        }
        await page.waitForTimeout(250);
    }
    console.log('⚠️ waitForFdtcCreateFormReady: مهلة ناعمة — إعادة تحميل fdtc/create مرة واحدة');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => { });
    await page.waitForTimeout(600);
    await page.waitForSelector('select', { state: 'attached', timeout: 12000 }).catch(() => { });
    return false;
}

/**
 * استخراج البريد وكلمة المرور من نص صفحة الاستعادة (Email: / Pass :)
 */
function parseRecoveryCredentialsFromText(text, nationalIDDigits) {
    if (!text) return null;
    let email = null;
    const emailLine = text.match(/Email\s*:\s*(\S+)/i);
    if (emailLine) email = emailLine[1].trim();
    if (!email) {
        const any = text.match(/([\w.+-]+@[\w.-]+\.[A-Za-z]{2,})/);
        if (any) email = any[1].trim();
    }
    let password = null;
    const passLine = text.match(/Pass\s*:\s*(\S+)/i) || text.match(/Password\s*:\s*(\S+)/i);
    if (passLine) password = passLine[1].trim();

    if (email && email.includes('@')) {
        return { email, password: password || nationalIDDigits || '' };
    }
    return null;
}

async function clickPortalLoginButton(page, passwordInput) {
    const loginSelectors = [
        'button:has-text("تسجيل الدخول")',
        'button[type="submit"]',
        'input[type="submit"]',
        'button:has-text("تسجيل")',
        'button:has-text("دخول")',
        'form button',
        'button.btn-primary'
    ];
    for (const selector of loginSelectors) {
        try {
            const btn = page.locator(selector).first();
            if (await btn.isVisible({ timeout: 1500 }).catch(() => false)) {
                await btn.click();
                return true;
            }
        } catch { /* next */ }
    }
    try {
        const textBtn = page.locator('button, input').filter({ hasText: /تسجيل الدخول|تسجيل|دخول|login/i }).first();
        if (await textBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
            await textBtn.click();
            return true;
        }
    } catch { /* */ }
    try {
        await passwordInput.focus();
        await page.keyboard.press('Enter');
        return true;
    } catch {
        return false;
    }
}

/**
 * محاولة تسجيل دخول واحدة على بوابة eksc؛ تُرجع true عند مغادرة صفحة الدخول بنجاح.
 */
async function submitPortalLogin(page, email, password) {
    await page.goto(PORTAL_LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => { });
    await page.locator('input[type="password"]').first().waitFor({ state: 'visible', timeout: 12000 }).catch(() => { });
    await page.waitForTimeout(350);

    const emailInput = page.locator('input[type="email"], input[type="text"]').first();
    if (!await emailInput.isVisible({ timeout: 10000 }).catch(() => false)) {
        console.log('⚠️ submitPortalLogin: حقل البريد غير ظاهر');
        return false;
    }
    await emailInput.click({ timeout: 2000 }).catch(() => { });
    await emailInput.fill('');
    await emailInput.fill(email);

    const passwordInput = page.locator('input[type="password"]').first();
    if (!await passwordInput.isVisible({ timeout: 5000 }).catch(() => false)) return false;
    await passwordInput.fill('');
    await passwordInput.fill(password);

    const clicked = await clickPortalLoginButton(page, passwordInput);
    if (!clicked) return false;

    try {
        await page.waitForURL((u) => {
            const s = typeof u === 'string' ? u : u.toString();
            return s.includes('/fdtc') || s.includes('/dashboard') || s.includes('/home') ||
                (s.includes('eksc.usc.edu.eg') && !s.includes('/login') && !s.includes('/register') && !s.includes('forget-password'));
        }, { timeout: 24000 });
        await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => { });
        await page.waitForTimeout(400);
        return true;
    } catch {
        await page.waitForTimeout(1800);
        const url = page.url();
        if (url.includes('/fdtc') || url.includes('/dashboard') || url.includes('/home')) return true;
        if (!url.includes('/login') && !url.includes('forget-password') && url.includes('eksc.usc.edu.eg')) return true;

        const body = (await page.locator('body').innerText().catch(() => '')).toLowerCase();
        const failHints = ['غير صحيحة', 'غير صحيح', 'خطأ فى', 'خطأ في', 'credentials', 'incorrect', 'invalid', 'does not match', 'these credentials'];
        if (failHints.some((h) => body.includes(h.toLowerCase()))) return false;
        return false;
    }
}

/**
 * استعادة كلمة المرور بالرقم القومي ثم قراءة البريد المعروض (كلمة المرور غالبًا الرقم القومي).
 */
async function runPortalPasswordRecovery(page, nationalIDDigits) {
    const nid = (nationalIDDigits || '').replace(/\D/g, '');
    if (nid.length !== 14) {
        console.log('⚠️ Recovery: رقم قومي غير صالح');
        return null;
    }

    console.log('🔄 فتح صفحة استعادة كلمة المرور...');
    await page.goto(PORTAL_FORGET_PASSWORD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => { });
    await page.waitForTimeout(500);

    let filled = false;
    const candidates = page.locator('input:not([type="password"]):not([type="hidden"]):not([type="submit"]):not([type="email"])');
    const n = await candidates.count();
    for (let i = 0; i < n; i++) {
        const inp = candidates.nth(i);
        if (!await inp.isVisible({ timeout: 500 }).catch(() => false)) continue;
        await inp.fill(nid);
        filled = true;
        console.log('✅ تم إدخال الرقم القومي في نموذج الاستعادة');
        break;
    }
    if (!filled) {
        const first = page.locator('input[type="text"], input[type="tel"]').first();
        if (await first.isVisible({ timeout: 3000 }).catch(() => false)) {
            await first.fill(nid);
            filled = true;
        }
    }
    if (!filled) {
        console.log('❌ Recovery: لم يُعثر على حقل الرقم القومي');
        return null;
    }

    const recoverBtn = page.locator('button, input[type="submit"]').filter({
        hasText: /إستعادة|استعادة|استرجاع|إرسال|submit/i
    }).first();
    if (await recoverBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
        await recoverBtn.click();
    } else {
        await page.keyboard.press('Enter');
    }

    await Promise.race([
        page.waitForFunction(
            () => /Email\s*:/i.test(document.body?.innerText || '') ||
                /@[\w.-]+\.[A-Za-z]{2,}/.test(document.body?.innerText || ''),
            { timeout: 14000 }
        ).catch(() => { }),
        page.waitForTimeout(5000)
    ]);
    const body = await page.locator('body').innerText().catch(() => '');
    console.log('📄 Recovery (أول 600 حرف):', body.substring(0, 600));

    const parsed = parseRecoveryCredentialsFromText(body, nid);
    if (parsed) {
        console.log('✅ تم استخراج بيانات من صفحة الاستعادة، البريد:', parsed.email);
    } else {
        console.log('⚠️ لم يُستخرج بريد من صفحة الاستعادة (قد تكون الرسالة مختلفة)');
    }
    return parsed;
}

/**
 * سلسلة ذكية: حساب جديد → كلمة التسجيل | حساب موجود → بريد النظام + الرقم القومي → استعادة → دخول بالبريد المعروض.
 */
async function runSmartPortalLogin(page, data, registrationHadConflict) {
    const emailKnown = (data.email || '').trim();
    const nid = (data.nationalID || '').replace(/\D/g, '');

    /**
     * يتحقق أننا لم نعد على /login فعلًا — بدون هذا قد يعتقد الكود أن الدخول نجح بينما الجلسة غير صالحة
     * فيُفوت تشغيل استعادة كلمة المرور من PORTAL_FORGET_PASSWORD_URL.
     */
    async function attempt(label, email, password) {
        console.log(`🔐 محاولة دخول [${label}] بريد=${email}`);
        const ok = await submitPortalLogin(page, email, password);
        if (!ok) return false;
        await page.waitForTimeout(600);
        const u = page.url();
        if (u.includes('/login')) {
            console.warn(`⚠️ محاولة [${label}] لم تُنشئ جلسة — ما زال على صفحة الدخول، نتابع للمحاولة التالية أو الاستعادة`);
            return false;
        }
        console.log(`✅ نجح تسجيل الدخول: ${label} → ${u}`);
        return true;
    }

    if (registrationHadConflict) {
        if (await attempt('بريد الطالب + الرقم القومي ككلمة مرور', emailKnown, nid)) return;
        if (await attempt('بريد الطالب + كلمة التسجيل الافتراضية', emailKnown, NEW_PORTAL_ACCOUNT_PASSWORD)) return;
        console.log(`📌 فتح ${PORTAL_FORGET_PASSWORD_URL} بعد فشل محاولتي الدخول مباشرة...`);
        const recovered = await runPortalPasswordRecovery(page, nid);
        if (recovered && recovered.email) {
            const pw = recovered.password || nid;
            if (await attempt('بعد الاستعادة (بريد البوابة)', recovered.email, pw)) return;
        }
    } else {
        if (await attempt('حساب جديد: كلمة التسجيل', emailKnown, NEW_PORTAL_ACCOUNT_PASSWORD)) return;
        if (await attempt('بريد الطالب + الرقم القومي', emailKnown, nid)) return;
        console.log(`📌 فتح ${PORTAL_FORGET_PASSWORD_URL} بعد فشل محاولتي الدخول...`);
        const recovered = await runPortalPasswordRecovery(page, nid);
        if (recovered && recovered.email) {
            const pw = recovered.password || nid;
            if (await attempt('بعد الاستعادة (بريد البوابة)', recovered.email, pw)) return;
        }
    }

    throw new Error('فشل تسجيل الدخول في بوابة التحول الرقمي بعد كل المحاولات (دخول + استعادة من صفحة نسيت كلمة المرور). تحقق من البريد والرقم القومي.');
}

function isBadFawryCell(s) {
    const t = (s == null ? '' : String(s)).trim();
    return !t || t === 'undefined' || t === 'null' || t === '-';
}

/**
 * استنتاج كود فوري من صف الجدول أو من كل الخلايا ثم من نص الصفحة (مهم على Linux / Hugging Face).
 */
function extractLikelyFawryCodeFromDtResult(result, bodyText = '') {
    const tryPick = (s) => {
        const t = (s == null ? '' : String(s)).trim();
        if (isBadFawryCell(t)) return '';
        if (/^\d{9,14}$/.test(t)) return t;
        return '';
    };

    let x = tryPick(result.fawryCode);
    if (x) return x;

    if (Array.isArray(result.allData)) {
        for (const cell of result.allData) {
            x = tryPick(cell);
            if (x) return x;
        }
    }

    const rawHtml = typeof result.pageContent === 'string' ? result.pageContent.replace(/<[^>]+>/g, ' ') : '';
    const blob = `${bodyText}\n${result.pageText || ''}\n${rawHtml}`;
    const labelMatch =
        blob.match(/رقم\s*فوري\s*[:\-]?\s*(\d{9,14})/i) ||
        blob.match(/فوري\s*[:\-]?\s*(\d{9,14})/i) ||
        blob.match(/Fawry\s*[:\-]?\s*(\d{9,14})/i);
    if (labelMatch && labelMatch[1]) {
        const n = labelMatch[1].trim();
        if (!/^01\d{8,10}$/.test(n)) return n;
    }
    const nums = blob.match(/\b\d{9,14}\b/g) || [];
    const uniq = [...new Set(nums.map((n) => n.trim()))];
    for (const n of uniq) {
        if (/^01\d{8,10}$/.test(n)) continue;
        if (n.length >= 9 && n.length <= 14) return n;
    }
    return '';
}

/** كود فوري نهائي بعد دمج الجدول + الاحتياط النصي */
function getFinalFawryCodeFromDtResult(result, bodyText = '') {
    let fawryCode = (result.fawryCode || '').toString().trim();
    if ((isBadFawryCell(fawryCode) || fawryCode === 'undefined') && Array.isArray(result.allData) && result.allData[2]) {
        fawryCode = String(result.allData[2]).trim();
    }
    if (isBadFawryCell(fawryCode) || fawryCode === 'undefined') {
        fawryCode = extractLikelyFawryCodeFromDtResult(result, bodyText);
    }
    if (isBadFawryCell(fawryCode) || fawryCode === 'undefined') return '';
    return fawryCode;
}

app.post(
    '/api/digital-transformation/register',
    automationCrypto.decryptAutomationBodyMiddleware,
    requireAutomationAdmin,
    async (req, res) => {
    console.log('\n🔔 ========== NEW REQUEST RECEIVED ==========');
    console.log('📥 Request Body:', JSON.stringify(req.body, null, 2));

    const {
        requestId, studentId, email, fullNameArabic,
        fullNameEnglish, phone, examLanguage, nationalID
    } = req.body;

    const automationPayload = {
        email: fixCommonEmailTypos(email),
        fullNameArabic, fullNameEnglish, phone, examLanguage, nationalID
    };

    console.log('📋 Extracted Data:');
    console.log('  - Email:', automationPayload.email);
    console.log('  - Arabic Name:', fullNameArabic);
    console.log('  - English Name:', fullNameEnglish);
    console.log('  - National ID:', nationalID);
    console.log('  - Phone:', phone);
    console.log('  - Exam Language:', examLanguage);
    console.log('🔔 ==========================================\n');

    console.log(`🚀 Starting automation for: ${automationPayload.email}`);

    const MAX_FULL_RETRIES = parseInt(process.env.DT_AUTOMATION_RETRIES || '3', 10) || 3;
    const RETRY_GAP_MS = parseInt(process.env.DT_RETRY_GAP_MS || '12000', 10) || 12000;

    try {
        let lastResult = null;
        let lastFawry = '';

        for (let attempt = 1; attempt <= MAX_FULL_RETRIES; attempt++) {
            console.log(`\n♻️ محاولة أتمتة كاملة ${attempt}/${MAX_FULL_RETRIES} (مناسب لسيرفرات بطيئة مثل HF)...\n`);

            try {
                lastResult = await runAutomation(automationPayload);
            } catch (runErr) {
                console.error(`❌ فشلت المحاولة ${attempt}:`, runErr.message);
                if (attempt === MAX_FULL_RETRIES) {
                    throw runErr;
                }
                await new Promise((r) => setTimeout(r, RETRY_GAP_MS));
                continue;
            }

            const bodyHint = (lastResult.pageText || '') + (typeof lastResult.pageContent === 'string' ? lastResult.pageContent : '');
            lastFawry = getFinalFawryCodeFromDtResult(lastResult, bodyHint);

            if (lastFawry) {
                console.log('✅ Automation success (كود فوري):', lastFawry);
                return res.json({
                    success: true,
                    data: { ...lastResult, fawryCode: String(lastFawry) },
                    serverMeta: { ...DT_SERVER_META_BASE, hasFawry: true, attempt }
                });
            }

            console.warn(`⚠️ المحاولة ${attempt}: لم يُستخرج كود فوري — إعادة تشغيل كاملة بعد ${RETRY_GAP_MS / 1000} ث...`);
            lastResult._failedAttempt = attempt;
            if (attempt < MAX_FULL_RETRIES) {
                await new Promise((r) => setTimeout(r, RETRY_GAP_MS));
            }
        }

        console.error('❌ التحول الرقمي: فشل بعد كل المحاولات', JSON.stringify(lastResult || {}).slice(0, 900));
        return res.status(422).json({
            success: false,
            error: `لم يُستخرج كود فوري بعد ${MAX_FULL_RETRIES} محاولات كاملة. السيرفر البعيد قد يكون بطيء جدًا تجاه موقع الجامعة — جرّب ترقية الـ Space أو تشغيل الأتمتة على VPS أقرب لمصر.`,
            data: lastResult,
            serverMeta: DT_SERVER_META_BASE
        });

    } catch (error) {
        console.error('❌ Automation failed:', error.message);
        try {
            // Attempt to take screenshot if possible (would require passing browser context)
        } catch (e) { }

        res.status(500).json({ success: false, error: error.message, serverMeta: DT_SERVER_META_BASE });
    }
});

// التحول الرقمي على الموقع الجديد (cuit.scu.eg) — خطوة واحدة في كل طلب، والمسار القديم أعلاه كما هو.
app.post(
    '/api/digital-transformation/cuit',
    automationCrypto.decryptAutomationBodyMiddleware,
    requireAutomationAdmin,
    async (req, res) => {
        const { step, requestId, ...data } = req.body || {};
        if (!isCuitStep(step)) return res.status(400).json({ success: false, error: 'خطوة غير معروفة.' });
        console.log(`[CUIT] ${step} start | request=${requestId}`);
        try {
            const result = await runCuitStep(step, data);
            console.log(`[CUIT] ${step} done | request=${requestId}`);
            return res.json({ success: true, data: result });
        } catch (error) {
            console.error(`[CUIT] ${step} failed | request=${requestId} |`, error.message);
            const known = error instanceof CuitError;
            return res.status(known ? 422 : 500).json({
                success: false,
                error: known ? error.message : 'حصل خطأ غير متوقع أثناء التقديم على موقع التحول الرقمي.'
            });
        }
    }
);

// =====================================================
// NEW: Electronic Payment Automation (USC Payment Portal)
// =====================================================

app.post(
    '/api/electronic-payment/create',
    automationCrypto.decryptAutomationBodyMiddleware,
    requireAutomationAdmin,
    async (req, res) => {
    console.log('\n💳 ========== NEW ELECTRONIC PAYMENT REQUEST ==========');
    console.log('📥 Request Body:', JSON.stringify(req.body, null, 2));

    const {
        requestId,
        studentId,
        email,
        fullNameArabic,
        nationalID,
        phone
    } = req.body;

    if (!email || !fullNameArabic || !nationalID || !phone) {
        return res.status(400).json({
            success: false,
            error: 'البيانات غير مكتملة. يرجى التأكد من (الاسم، البريد الإلكتروني، الرقم القومي، الموبايل).'
        });
    }

    try {
        const result = await enqueueElectronicPayment(async ({ queuePosition, queuedMs }) => {
            console.log(`[EP][QUEUE] start | position=${queuePosition} waitedMs=${queuedMs}`);
            return runElectronicPaymentAutomation({
                email,
                fullNameArabic,
                nationalID,
                phone
            });
        });

        console.log('✅ Electronic payment automation success:', result);

        const orderNumber = (result.orderNumber || '').toString().trim();
        if (!orderNumber) {
            console.error('[EP] ❌ لم يُستخرج رقم الطلب من صفحة فوري');
            return res.status(422).json({
                success: false,
                error: 'لم يُستخرج رقم الطلب من بوابة الدفع. راجع سجلات السيرفر (Playwright على Linux يحتاج: npx playwright install --with-deps) أو أعد المحاولة.',
                data: {
                    studentId: studentId || '',
                    requestId: requestId || '',
                    rawText: (result.rawText || '').slice(0, 2500)
                }
            });
        }

        // نرجع البيانات للـ Frontend ليحفظها في Firestore
        res.json({
            success: true,
            data: {
                studentId: studentId || '',
                requestId: requestId || '',
                name: fullNameArabic,
                email: email,
                nationalID: nationalID,
                mobile: phone,
                orderNumber,
                serviceType: result.serviceType || 'دبلوم (2026-2027)',
                entity: result.entity || 'كلية التربية (دراسات عليا)',
                status: result.status || 'NEW',
                rawText: result.rawText || ''
            }
        });
    } catch (error) {
        console.error('❌ Electronic payment automation failed:', error.message);
        res.status(500).json({
            success: false,
            error: error.message || 'فشل في أتمتة الدفع الإلكتروني'
        });
    }
});

async function runAutomation(data) {
    const browser = await chromium.launch({
        headless: true, // Changed to true for production
        args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--disable-gpu', '--disable-dev-shm-usage']
    });
    const context = await browser.newContext({
        viewport: null, // Let the window size dictate the viewport
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    });
    const page = await context.newPage();

    const slowMs = parseInt(process.env.PLAYWRIGHT_SLOW_MS || '90000', 10) || 90000;
    page.setDefaultTimeout(slowMs);
    page.setDefaultNavigationTimeout(slowMs);

    try {
        // 1. Navigate directly to registration page
        console.log('🌍 Step 1: Navigating to registration page...');
        await page.goto(PORTAL_REGISTER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
        console.log('✅ Page loaded, URL:', page.url());
        await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => { });
        await page.locator('input[type="password"]').first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => { });
        await page.waitForTimeout(500);

        console.log('📝 Step 2: Attempting registration...');
        let needsLogin = false;
        let registrationAttempted = true;

        // Wait for form to be visible
        await page.waitForSelector('input', { timeout: 10000 }).catch(() => {
            console.log('⚠️ No inputs found on registration page');
        });

        // Get all non-password inputs
        const allInputs = await page.locator('input:not([type="password"])').all();
        console.log(`🔍 Found ${allInputs.length} input fields`);

        // Track what we've filled
        let filledArabicName = false;
        let filledEnglishName = false;

        // Smart fill
        for (let i = 0; i < allInputs.length; i++) {
            const input = allInputs[i];

            try {
                const type = await input.getAttribute('type') || '';
                const name = (await input.getAttribute('name') || '').toLowerCase();
                const placeholder = (await input.getAttribute('placeholder') || '');
                const placeholderLower = placeholder.toLowerCase();

                let valueToFill = null;
                let fieldLabel = '';

                // Email (highest priority - most specific)
                if (type === 'email' || name.includes('email') || placeholderLower.includes('email') || placeholderLower.includes('بريد')) {
                    valueToFill = data.email;
                    fieldLabel = 'Email';
                }
                // Phone
                else if (type === 'tel' || name.includes('phone') || name.includes('mobile') || name.includes('tel') ||
                    placeholderLower.includes('هاتف') || placeholderLower.includes('محمول') || placeholderLower.includes('جوال') || placeholderLower.includes('موبايل')) {
                    valueToFill = data.phone;
                    fieldLabel = 'Phone';
                }
                // National ID
                else if (name.includes('national') || name.includes('nid') ||
                    placeholderLower.includes('قومي') || placeholderLower.includes('هوية') || placeholder.includes('رقم قومي')) {
                    valueToFill = data.nationalID;
                    fieldLabel = 'National ID';
                }
                // Name fields - be VERY careful here
                else if (name.includes('name') || placeholderLower.includes('اسم') || placeholderLower.includes('name')) {
                    // Strategy: Look at the EXACT placeholder text
                    const hasArabicKeyword = placeholder.includes('العربية') || placeholder.includes('عربي') || placeholder.includes('عربى');
                    const hasEnglishKeyword = placeholder.includes('الإنجليزية') || placeholder.includes('انجليزي') || placeholder.includes('إنجليزي') || placeholder.includes('English') || placeholder.includes('english');

                    if (hasArabicKeyword && !filledArabicName) {
                        valueToFill = data.fullNameArabic;
                        fieldLabel = 'Arabic Name';
                        filledArabicName = true;
                    }
                    else if (hasEnglishKeyword && !filledEnglishName) {
                        valueToFill = data.fullNameEnglish;
                        fieldLabel = 'English Name';
                        filledEnglishName = true;
                    }
                    else if (!filledArabicName) {
                        valueToFill = data.fullNameArabic;
                        fieldLabel = 'Arabic Name (first field)';
                        filledArabicName = true;
                    }
                    else if (!filledEnglishName) {
                        valueToFill = data.fullNameEnglish;
                        fieldLabel = 'English Name (second field)';
                        filledEnglishName = true;
                    }
                }

                if (valueToFill) {
                    await input.fill(valueToFill);
                    console.log(`✅ ${fieldLabel}: "${valueToFill}"`);
                }

            } catch (e) {
                console.log(`❌ Field ${i} error:`, e.message);
            }
        }

        // Fill ALL password fields
        console.log('🔐 Filling password fields...');
        const password = 'StudentPass123!';
        const passInputs = await page.locator('input[type="password"]').all();
        for (let i = 0; i < passInputs.length; i++) {
            try {
                await passInputs[i].fill(password);
            } catch (e) {
                console.log(`❌ Password ${i} error:`, e.message);
            }
        }

        // Submit registration form
        console.log('📤 Step 3: Submitting registration form...');
        let submitted = false;

        // Try multiple methods to find and click submit button
        const submitSelectors = [
            'button[type="submit"]',
            'input[type="submit"]',
            'button:has-text("تسجيل")',
            'button:has-text("حفظ")',
            'button:has-text("إرسال")',
            'form button',
            'button.submit',
            'button.btn-primary'
        ];

        for (const selector of submitSelectors) {
            try {
                const btn = page.locator(selector).first();
                const isVisible = await btn.isVisible({ timeout: 2000 }).catch(() => false);
                if (isVisible) {
                    console.log(`✅ Found submit button with selector: ${selector}`);
                    await btn.click();
                    submitted = true;
                    console.log('✅ Clicked submit button');
                    break;
                }
            } catch (e) {
                // Continue to next selector
            }
        }

        // If still not submitted, try text-based search
        if (!submitted) {
            try {
                const textBtn = page.locator('button, input').filter({ hasText: /تسجيل|حفظ|إرسال|submit/i }).first();
                const isVisible = await textBtn.isVisible({ timeout: 2000 }).catch(() => false);
                if (isVisible) {
                    await textBtn.click();
                    submitted = true;
                    console.log('✅ Clicked submit button (text-based)');
                }
            } catch (e) {
                console.log('⚠️ Text-based button search failed');
            }
        }

        // Last resort: Press Enter
        if (!submitted) {
            console.log('⚠️ Submit button not found, trying Enter key...');
            try {
                // Focus on last input field first
                const lastInput = page.locator('input').last();
                if (await lastInput.isVisible({ timeout: 1000 }).catch(() => false)) {
                    await lastInput.focus();
                }
                await page.keyboard.press('Enter');
                submitted = true;
                console.log('✅ Pressed Enter to submit');
            } catch (e) {
                console.log('❌ Error pressing Enter:', e.message);
            }
        }

        if (!submitted) {
            console.log('⚠️ Could not submit registration form - will check result anyway');
        }

        // Wait for response and check for error messages
        console.log('⏳ Step 4: Waiting for registration response...');

        await Promise.race([
            page.waitForURL((u) => !String(u).includes('/register'), { timeout: 7000 }).catch(() => { }),
            page.waitForTimeout(1600)
        ]);

        // Check multiple times for error messages (they might appear with delay)
        let hasError = false;
        let checkAttempts = 0;
        const maxChecks = 3;

        while (checkAttempts < maxChecks && !hasError) {
            checkAttempts++;
            console.log(`🔍 Checking for errors (attempt ${checkAttempts}/${maxChecks})...`);

            // Get current page state
            const currentURL = page.url();
            const pageText = await page.locator('body').innerText().catch(() => '');
            const pageHTML = await page.content().catch(() => '');

            // Check for specific error messages in text
            const errorMessages = [
                'مُستخدم من قبل',
                'مستخدم من قبل',
                'مستخدمة من قبل',
                'البريد الالكتروني مُستخدم',
                'البريد الإلكتروني مُستخدم',
                'الرقم القومي مُستخدم',
                'قيمة الحقل',
                'قيمة الحقل الرقم القومى مُستخدم',
                'قيمة الحقل البريد الالكتروني مُستخدم',
                'already in use',
                'already exists',
                'مستخدم',
                'موجود'
            ];

            hasError = errorMessages.some(msg =>
                pageText.includes(msg) || pageHTML.includes(msg)
            );

            // Also check for error elements in DOM
            if (!hasError) {
                const errorElements = await page.locator('.error, .alert, [class*="error"], [class*="alert"], [class*="danger"], .text-danger, .text-error').count();
                if (errorElements > 0) {
                    const errorText = await page.locator('.error, .alert, [class*="error"], [class*="alert"], [class*="danger"], .text-danger, .text-error').first().innerText().catch(() => '');
                    hasError = errorMessages.some(msg => errorText.includes(msg));
                    if (hasError) {
                        console.log('✅ Found error in error elements:', errorText.substring(0, 100));
                    }
                }
            }

            // Check if still on registration page (indicates failure)
            const passwordInputsCount = await page.locator('input[type="password"]').count();
            const stillOnRegisterPage = currentURL.includes('/register') && passwordInputsCount >= 2;

            if (hasError || (stillOnRegisterPage && checkAttempts === maxChecks)) {
                break;
            }

            // Wait a bit before next check
            if (checkAttempts < maxChecks) {
                await page.waitForTimeout(1200);
            }
        }

        const currentURL = page.url();
        const passwordInputsCount = await page.locator('input[type="password"]').count();
        const stillOnRegisterPage = currentURL.includes('/register') && passwordInputsCount >= 2;

        console.log('🔍 Step 4 Result:');
        console.log('  - Current URL:', currentURL);
        console.log('  - Has error:', hasError);
        console.log('  - Still on register page:', stillOnRegisterPage);
        console.log('  - Password inputs count:', passwordInputsCount);

        const registrationHadConflict = hasError || stillOnRegisterPage;

        // If error found or still on register page → نفترض حسابًا موجودًا على البوابة
        if (hasError || stillOnRegisterPage) {
            console.log('⚠️ Registration failed - Field value already in use (or still on register)');
            console.log('🔄 Step 5: سيتم تسجيل الدخول بسلسلة ذكية (بريد/رقم قومي → استعادة إن لزم)...');
            needsLogin = true;
        } else {
            // Check if we successfully registered (URL changed to login or dashboard)
            if (currentURL.includes('/login') || currentURL.includes('/dashboard') || currentURL.includes('/home')) {
                console.log('✅ Registration successful, proceeding to login...');
                needsLogin = true;
            } else {
                // If URL changed but not to login, might be already logged in
                console.log('ℹ️ URL changed, checking if login is needed...');
                const hasLoginForm = await page.locator('input[type="email"]').isVisible({ timeout: 2000 }).catch(() => false);
                if (hasLoginForm) {
                    console.log('Login form found, needs login');
                    needsLogin = true;
                } else {
                    // Might be already logged in, skip login
                    console.log('✅ Already logged in, skipping login step');
                }
            }
        }

        // 2. Login — سلسلة ذكية (حساب جديد / قديم + استعادة)
        if (needsLogin) {
            console.log('🔐 Step 6: تسجيل الدخول (ذكي)...');
            await runSmartPortalLogin(page, data, registrationHadConflict);
            console.log('✅ Step 6 انتهى، URL:', page.url());
        } else {
            console.log('ℹ️ Login not needed, already logged in');
        }

        await page.waitForTimeout(500);
        if (page.url().includes('/login')) {
            throw new Error(
                'ما زال المتصفح على صفحة تسجيل الدخول بعد المحاولات. تحقق من البريد الإلكتروني (مثل عدم كتابة gmail.coms بدلاً من gmail.com) وأن الرقم القومي أو كلمة المرور صحيحة.'
            );
        }

        // 3. Navigate directly to registration form — إذا أعاد الموقع توجيهًا للّوجين فالجلسة غير صالحة
        console.log('📚 Step 7: Navigating to form page (fdtc/create)...');
        const fdtcCreateUrl = 'https://eksc.usc.edu.eg/fdtc/create';
        await page.goto(fdtcCreateUrl, { waitUntil: 'domcontentloaded', timeout: slowMs });
        await page.waitForTimeout(1200);
        let formPageUrl = page.url();
        if (formPageUrl.includes('/login')) {
            console.warn('⚠️ fdtc/create أعاد التوجيه لصفحة الدخول — إعادة محاولة الدخول ثم فتح النموذج');
            await runSmartPortalLogin(page, data, registrationHadConflict);
            await page.waitForTimeout(600);
            await page.goto(fdtcCreateUrl, { waitUntil: 'domcontentloaded', timeout: slowMs });
            await page.waitForTimeout(1200);
            formPageUrl = page.url();
        }
        if (formPageUrl.includes('/login')) {
            throw new Error(
                'لا يمكن فتح نموذج التحول الرقمي: الموقع يعيدك لتسجيل الدخول بلا جلسة صالحة. تحقق من البريد المطابق لحسابك على البوابة، والرقم القومي ككلمة مرور، وتصحيح أخطاء البريد (مثل gmail.com وليس gmail.coms).'
            );
        }
        console.log('✅ Form page loaded, URL:', formPageUrl);
        console.log('⏳ Waiting for form elements (stable)...');
        const formReady = await waitForFdtcCreateFormReady(page);
        if (!formReady) {
            console.log('⚠️ النموذج قد لا يكون كاملًا بعد إعادة التحميل — المتابعة مع محاولة التعبئة');
        }

        // 4. Check if fields are already filled (مسجلين قبل كده)
        console.log('🔍 Step 8: Checking if form fields are already filled...');
        let fieldsAlreadyFilled = false;

        try {
            // Check phone field
            const phoneInput = page.locator('input[placeholder*="تليفون"], input[placeholder*="whatsapp"], input[placeholder*="WhatsApp"], input[type="tel"]').first();
            if (await phoneInput.isVisible({ timeout: 2000 }).catch(() => false)) {
                const phoneValue = await phoneInput.inputValue().catch(() => '');
                if (phoneValue && phoneValue.trim() !== '') {
                    console.log('⚠️ Phone field is already filled:', phoneValue);
                    fieldsAlreadyFilled = true;
                }
            }

            // Check dropdowns (selects)
            const selects = await page.locator('select').all();
            for (const select of selects) {
                const selectedValue = await select.evaluate(el => {
                    const selectedOption = el.options[el.selectedIndex];
                    return selectedOption ? selectedOption.text.trim() : '';
                });
                if (selectedValue && !isSelectUnsetLabel(selectedValue)) {
                    console.log(`⚠️ Select field is already filled: ${selectedValue}`);
                    fieldsAlreadyFilled = true;
                    break;
                }
            }
        } catch (e) {
            console.log('⚠️ Error checking filled fields:', e.message);
        }

        // If fields are already filled, create new registration
        if (fieldsAlreadyFilled) {
            console.log('📝 Fields are already filled! Creating new registration...');

            // Try to find and click "حجز جديد" or "New Booking" button
            try {
                const newBookingBtn = page.locator('button, a').filter({ hasText: /حجز جديد|New Booking|تسجيل جديد|إضافة جديد/ }).first();
                if (await newBookingBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
                    await newBookingBtn.click();
                    console.log('✅ Clicked "حجز جديد" button');
                    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => { });
                    await page.waitForTimeout(1000);
                } else {
                    // Alternative: Navigate away and back to reset form
                    console.log('⚠️ "حجز جديد" button not found, navigating to reset form...');
                    await page.goto('https://eksc.usc.edu.eg/fdtc', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => { });
                    await page.waitForTimeout(1000);
                    await page.goto('https://eksc.usc.edu.eg/fdtc/create', { waitUntil: 'domcontentloaded', timeout: 15000 });
                    await waitForFdtcCreateFormReady(page, { maxMs: 22000 });
                }
            } catch (e) {
                console.log('⚠️ Error creating new registration, trying to clear and refill...', e.message);
                // Fallback: Try to clear fields manually
                try {
                    const allInputs = await page.locator('input:not([type="password"])').all();
                    for (const input of allInputs) {
                        await input.clear().catch(() => { });
                    }
                    // Reset selects
                    const allSelects = await page.locator('select').all();
                    for (const select of allSelects) {
                        await select.selectOption({ index: 0 }).catch(() => { });
                    }
                    await page.waitForTimeout(500);
                } catch (clearError) {
                    console.log('⚠️ Could not clear fields:', clearError.message);
                }
            }
        }

        // 5. Fill Registration Form - ULTRA FAST
        console.log('📝 Step 9: Filling registration form quickly...');

        // Wait for all form elements to be ready
        await page.waitForSelector('input, select', { timeout: 5000 }).catch(() => { });
        await page.waitForTimeout(500); // Small wait for form to be interactive

        // Fill inputs in parallel - IMMEDIATELY without waiting for visibility checks
        const fillPromises = [];

        // Fill phone/whatsapp field - MOVED TO AFTER SELECTS
        // const phoneSelectors = ...

        // Fill Arabic name - FAST
        const arabicSelectors = [
            'input[name="Name_Ar"]',
            'input[name="name_ar"]',
            'input[placeholder*="العربية"]',
            'input[placeholder*="عربي"]',
            'input[name*="arabic"]',
            'input[name*="ar_name"]'
        ];

        for (const selector of arabicSelectors) {
            try {
                const arabicNameInput = page.locator(selector).first();
                const isVisible = await arabicNameInput.isVisible({ timeout: 1000 }).catch(() => false);
                if (isVisible) {
                    fillPromises.push(
                        arabicNameInput.clear({ timeout: 1000 }).catch(() => { })
                            .then(() => arabicNameInput.fill(data.fullNameArabic, { timeout: 1000 }))
                            .then(() => console.log('✅ Filled Arabic name'))
                    );
                    break;
                }
            } catch (e) {
                // Continue
            }
        }

        // Fill English name - FAST
        const englishSelectors = [
            'input[name="Name_En"]',
            'input[name="name_en"]',
            'input[placeholder*="الإنجليزية"]',
            'input[placeholder*="إنجليزي"]',
            'input[placeholder*="English"]',
            'input[name*="english"]',
            'input[name*="en_name"]'
        ];

        for (const selector of englishSelectors) {
            try {
                const englishNameInput = page.locator(selector).first();
                const isVisible = await englishNameInput.isVisible({ timeout: 1000 }).catch(() => false);
                if (isVisible) {
                    fillPromises.push(
                        englishNameInput.clear({ timeout: 1000 }).catch(() => { })
                            .then(() => englishNameInput.fill(data.fullNameEnglish, { timeout: 1000 }))
                            .then(() => console.log('✅ Filled English name'))
                    );
                    break;
                }
            } catch (e) {
                // Continue
            }
        }

        // Execute all input fills in parallel
        await Promise.all(fillPromises);
        await page.waitForTimeout(300); // Small wait for inputs to settle

        // ------------------------------------------------------------------
        // SIMPLE STRATEGY: Fill ALL visible inputs and selects in order
        // ------------------------------------------------------------------
        console.log('📝 Step 10: Simple Sequential Filling (No Label Matching)...');
        await page.waitForTimeout(400);

        // 1. Fill ALL text/tel inputs (Names + Phone)
        console.log('📝 Filling all text inputs...');
        const formInputs = await page.locator('input:not([type="password"]):not([type="hidden"]):not([disabled])').all();
        console.log(`Found ${formInputs.length} fillable inputs`);


        for (let i = 0; i < formInputs.length; i++) {
            try {
                const input = formInputs[i];
                const type = await input.getAttribute('type');
                const placeholder = await input.getAttribute('placeholder') || '';
                const name = await input.getAttribute('name') || '';
                const currentValue = await input.inputValue();

                console.log(`Input ${i}: type="${type}", placeholder="${placeholder}", name="${name}"`);

                // Skip if already filled
                if (currentValue && currentValue.trim() !== '') {
                    console.log(`  ↳ Already filled: ${currentValue.substring(0, 20)}`);
                    continue;
                }

                // Determine what to fill - BE VERY STRICT
                let valueToFill = '';
                let fieldType = '';

                // PHONE - Must have explicit indicators
                if (type === 'tel' ||
                    placeholder.toLowerCase().includes('تليفون') ||
                    placeholder.toLowerCase().includes('whatsapp') ||
                    placeholder.toLowerCase().includes('هاتف') ||
                    placeholder.toLowerCase().includes('phone') ||
                    placeholder.toLowerCase().includes('mobile') ||
                    name.toLowerCase().includes('phone') ||
                    name.toLowerCase().includes('mobile') ||
                    name.toLowerCase().includes('tel') ||
                    /^mobile$/i.test(name.trim())) {
                    valueToFill = data.phone;
                    fieldType = 'PHONE';
                }
                // ARABIC NAME - Must have explicit indicators
                else if (placeholder.includes('عربي') ||
                    placeholder.includes('العربية') ||
                    placeholder.includes('عربى') ||
                    name.toLowerCase().includes('arabic') ||
                    name.toLowerCase().includes('ar_name') ||
                    /^name_ar$/i.test(name.trim())) {
                    valueToFill = data.fullNameArabic;
                    fieldType = 'ARABIC NAME';
                }
                // ENGLISH NAME - Must have explicit indicators
                else if (placeholder.includes('إنجليزي') ||
                    placeholder.includes('الإنجليزية') ||
                    placeholder.includes('انجليزي') ||
                    placeholder.toLowerCase().includes('english') ||
                    name.toLowerCase().includes('english') ||
                    name.toLowerCase().includes('en_name') ||
                    /^name_en$/i.test(name.trim())) {
                    valueToFill = data.fullNameEnglish;
                    fieldType = 'ENGLISH NAME';
                }
                // If we can't identify it clearly, SKIP IT
                else {
                    console.log(`  ↳ SKIPPED (unclear field type)`);
                    continue;
                }

                if (valueToFill) {
                    await input.scrollIntoViewIfNeeded();
                    await input.fill(valueToFill, { force: true });
                    console.log(`  ✅ Filled ${fieldType}: ${valueToFill.substring(0, 20)}...`);
                }
            } catch (e) {
                console.log(`Input ${i} error:`, e.message);
            }
        }

        await page.waitForTimeout(500);

        // 2. Fill ALL selects (Training Type, College, University)
        console.log('📋 Filling all select dropdowns...');
        const allSelects = await page.locator('select:not([disabled])').all();
        console.log(`Found ${allSelects.length} select dropdowns`);

        for (let i = 0; i < allSelects.length; i++) {
            try {
                const select = allSelects[i];
                const options = await select.locator('option').allInnerTexts();
                const optionsStr = options.join(' ').toLowerCase();

                console.log(`Select ${i}: ${options.length} options`);

                // Check what this select contains
                let selectedSomething = false;

                // Training Type (Check for keywords like 'exam', 'training', 'arabic', 'english')
                // FIXED: Don't require BOTH arabic and english. Just 'test' or 'training' keywords are enough.
                if (optionsStr.includes('اختبار') || optionsStr.includes('تدريب') || (optionsStr.includes('عربي') && optionsStr.includes('انجليزي'))) {
                    console.log(`Select ${i}: Detected TRAINING TYPE (Keywords found)`);
                    console.log(`  Target from DB: "${data.examLanguage}"`);

                    // Helper to normalize Arabic & cleaning
                    const normalizeText = (text) => {
                        return text
                            .toLowerCase()
                            .replace(/[()]/g, '')     // Remove brackets
                            .replace(/[أإآ]/g, 'ا')    // Normalize Alef
                            .replace(/[ة]/g, 'ه')     // Normalize Taa Marbouta
                            .replace(/[ى]/g, 'ي')     // Normalize Yaa
                            .replace(/\s+/g, ' ')     // Normalize spaces
                            .trim();
                    };

                    const targetNorm = normalizeText(data.examLanguage);
                    // Split target into words, handle typo "بالغة" -> ignore small words
                    const targetWords = targetNorm.split(' ').filter(w => w.length > 3 || w === 'فقط');

                    console.log(`  Target Normalized: "${targetNorm}"`);
                    console.log(`  Target Keywords: ${JSON.stringify(targetWords)}`);

                    let bestMatch = null;
                    let bestScore = -1;

                    for (const opt of options) {
                        const optNorm = normalizeText(opt);
                        if (optNorm.includes('اختر') || optNorm === 'select') continue;

                        let score = 0;

                        // 1. Exact match bonus (after normalization) mechanism
                        if (optNorm === targetNorm) score += 100;

                        // 2. Keyword overlap
                        for (const word of targetWords) {
                            if (optNorm.includes(word)) score += 10;
                        }

                        // 3. Language specific bonus
                        // 3. Language specific bonus (Use roots to handle ه vs ي endings)
                        // English indicators
                        const isTargetEnglish = targetNorm.includes('english') || targetNorm.includes('انجليز');
                        const isOptEnglish = optNorm.includes('english') || optNorm.includes('انجليز');

                        if (isTargetEnglish && isOptEnglish) score += 20;

                        // Arabic indicators
                        const isTargetArabic = targetNorm.includes('arabic') || targetNorm.includes('عرب');
                        const isOptArabic = optNorm.includes('arabic') || optNorm.includes('عرب');

                        if (isTargetArabic && isOptArabic) score += 20;

                        // 4. Test Only specific bonus
                        if (targetNorm.includes('اختبار') && optNorm.includes('اختبار')) score += 5;
                        if (targetNorm.includes('test') && optNorm.includes('test')) score += 5;

                        console.log(`  > Option: "${opt}" (Norm: "${optNorm}") -> Score: ${score}`);

                        if (score > bestScore) {
                            bestScore = score;
                            bestMatch = opt;
                        }
                    }

                    console.log(`  🏆 Winner: "${bestMatch}" (Score: ${bestScore})`);

                    if (bestMatch && bestScore > 0) {
                        await select.selectOption({ label: bestMatch });
                        console.log(`  ✅ Selected (Best Match): "${bestMatch}" (Score: ${bestScore})`);
                        selectedSomething = true;
                    } else {
                        console.log(`  ⚠️ No good match found for "${data.examLanguage}"`);
                        // DO NOT rely on generic fallback for this important field
                        // Try to select index 1 explicitly here but log it
                        if (options.length > 1) {
                            console.log(`  ⚠️ Force selecting index 1 as fallback for Training Type`);
                            await select.selectOption({ index: 1 });
                            selectedSomething = true; // Prevent generic fallback from overwriting log
                        }
                    }
                }

                // College (has التربية, الحقوق, etc)
                if (!selectedSomething && (optionsStr.includes('تربية') || optionsStr.includes('حقوق') || optionsStr.includes('طب'))) {
                    console.log(`Select ${i}: Detected COLLEGE`);
                    const educationOpt = options.find(o => o.includes('التربية') && !o.includes('النوعية') && !o.includes('الرياضية'));
                    if (educationOpt) {
                        await select.selectOption({ label: educationOpt });
                        console.log(`✅ Selected: ${educationOpt}`);
                        selectedSomething = true;
                    }
                }

                // University (has جامعة options)
                if (!selectedSomething && (optionsStr.includes('جامعة') || optionsStr.includes('سادات'))) {
                    console.log(`Select ${i}: Detected UNIVERSITY`);
                    const sadatOpt = options.find(o => o.includes('السادات') || o.includes('Sadat'));
                    if (sadatOpt) {
                        await select.selectOption({ label: sadatOpt });
                        console.log(`✅ Selected: ${sadatOpt}`);
                        selectedSomething = true;
                    }
                }

                // Fallback: Select index 1 if nothing matched
                if (!selectedSomething && options.length > 1) {
                    await select.selectOption({ index: 1 });
                    console.log(`⚠️ Select ${i}: Fallback to index 1 (${options[1]})`);
                }

            } catch (e) {
                console.log(`Select ${i} error:`, e.message);
            }
        }


        await page.waitForTimeout(450);

        // انتظار قصير أو استقرار الجدول بعد الحفظ (أيهما أسرع)
        console.log('⏳ جاهزية الحفظ...');
        await page.waitForTimeout(900);

        console.log('✅ All fields filled, proceeding to Save NOW');

        // Save - FAST & AGGRESSIVE
        console.log('💾 Step 11: Clicking Save button FAST...');
        let saveClicked = false;

        // Try multiple methods to find save button
        const saveSelectors = [
            'button:has-text("حفظ")',
            'button[type="submit"]',
            'input[type="submit"]',
            'button:has-text("Save")',
            'button:has-text("إرسال")',
            'form button',
            'button.btn-primary',
            'button.btn-success'
        ];

        for (const selector of saveSelectors) {
            try {
                const btn = page.locator(selector).first();
                const isVisible = await btn.isVisible({ timeout: 500 }).catch(() => false);
                if (isVisible) {
                    console.log(`✅ Found save button with selector: ${selector}`);
                    await btn.click({ force: true }); // Force click
                    saveClicked = true;
                    console.log('✅ Clicked save button (FORCED)');
                    break;
                }
            } catch (e) {
                console.log(`Selector ${selector} failed: ${e.message}`);
            }
        }

        // Try text-based search
        if (!saveClicked) {
            try {
                console.log('Trying text-based button search...');
                const textBtn = page.locator('button, input').filter({ hasText: /حفظ|Save|إرسال|submit/i }).first();
                const isVisible = await textBtn.isVisible({ timeout: 500 }).catch(() => false);
                if (isVisible) {
                    await textBtn.click({ force: true });
                    saveClicked = true;
                    console.log('✅ Clicked save button (text-based FORCED)');
                }
            } catch (e) {
                console.log('⚠️ Text-based save button search failed:', e.message);
            }
        }

        // Last resort: Press Enter
        if (!saveClicked) {
            console.log('⚠️ Save button not found, trying Enter key...');
            try {
                await page.keyboard.press('Enter');
                saveClicked = true;
                console.log('✅ Pressed Enter to save');
            } catch (e) {
                console.log('❌ Error pressing Enter:', e.message);
            }
        }

        if (!saveClicked) {
            console.log('⚠️ Could not find save button - will check result anyway');
        }

        console.log('⏳ انتظار التنقل أو ظهور الجدول بعد الحفظ...');
        await Promise.race([
            page.waitForURL('**/fdtc/**', { timeout: 20000 }).catch(() => { }),
            page.waitForSelector('table tbody tr', { timeout: 20000 }).catch(() => { }),
            page.waitForTimeout(8000)
        ]);
        await page.waitForTimeout(2000);
        await Promise.race([
            page.waitForSelector('table tbody tr', { state: 'visible', timeout: 12000 }).catch(() => { }),
            page.waitForTimeout(3000)
        ]);
        await page.waitForTimeout(2500);

        // 6. Extract Data from Table (أكواد التحول الرقمي)
        console.log('🔍 Step 12: Extracting data from digital transformation codes page...');

        // Wait for table or any data container
        await page.waitForSelector('table tbody', { timeout: 15000 }).catch(() => {
            console.log('⚠️ Table tbody not found, trying to find data in other formats...');
        });

        let result = {};

        // Try to extract from table
        try {
            const table = page.locator('table').first();
            if (await table.isVisible({ timeout: 3000 }).catch(() => false)) {
                // Get ONLY tbody rows (skip thead)
                const rows = await table.locator('tbody tr').all();
                console.log(`Found ${rows.length} data rows in table (excluding header)`);

                if (rows.length > 0) {
                    const nidNorm = (data.nationalID || '').replace(/\D/g, '');
                    const emailNorm = (data.email || '').toString().toLowerCase().trim();
                    const emailLocal = emailNorm.split('@')[0] || '';

                    const isHeaderRowCells = (cells) => {
                        const f = (cells[0] || '').trim();
                        return f === 'م' || f === 'الإسم' || f === 'Name' || f === '#' || f === 'No';
                    };

                    let bestCells = null;
                    let bestScore = -1;
                    for (let ri = rows.length - 1; ri >= 0; ri--) {
                        const rowCells = await rows[ri].locator('td').allInnerTexts();
                        if (!rowCells || rowCells.length < 3) continue;
                        if (isHeaderRowCells(rowCells)) continue;
                        const blob = rowCells.join('\t').toLowerCase();
                        let score = ri;
                        if (nidNorm && blob.includes(nidNorm)) score += 5000;
                        if (emailNorm && blob.includes(emailNorm)) score += 4000;
                        if (emailLocal.length > 3 && blob.includes(emailLocal)) score += 2000;
                        const c2 = (rowCells[2] || '').trim();
                        if (/^\d{9,14}$/.test(c2) && !/^01\d{8,10}$/.test(c2)) score += 500;
                        if (score > bestScore) {
                            bestScore = score;
                            bestCells = rowCells;
                        }
                    }

                    let cells = bestCells;
                    if (!cells) {
                        const lastRow = rows[rows.length - 1];
                        cells = await lastRow.locator('td').allInnerTexts();
                    }

                    console.log(`Extracted ${cells.length} cells (row score=${bestScore})`);
                    console.log('Cell values:', cells);

                    const firstCell = cells[0]?.trim() || '';
                    if (firstCell === 'م' || firstCell === 'الإسم' || firstCell === 'Name') {
                        console.log('⚠️ WARNING: best row looks like header, trying second-to-last...');
                        if (rows.length > 1) {
                            const secondLastRow = rows[rows.length - 2];
                            const newCells = await secondLastRow.locator('td').allInnerTexts();
                            console.log('Second-to-last row cells:', newCells);
                            result = {
                                serialNumber: newCells[0]?.trim() || '',
                                name: newCells[1]?.trim() || '',
                                fawryCode: newCells[2]?.trim() || '',
                                mobile: newCells[3]?.trim() || '',
                                whatsapp: newCells[4]?.trim() || '',
                                type: newCells[5]?.trim() || '',
                                value: newCells[6]?.trim() || '',
                                status: newCells[7]?.trim() || '',
                                saveDate: newCells[8]?.trim() || '',
                                allData: newCells
                            };
                        }
                    } else {
                        result = {
                            serialNumber: cells[0]?.trim() || '',
                            name: cells[1]?.trim() || '',
                            fawryCode: cells[2]?.trim() || '',
                            mobile: cells[3]?.trim() || '',
                            whatsapp: cells[4]?.trim() || '',
                            type: cells[5]?.trim() || '',
                            value: cells[6]?.trim() || '',
                            status: cells[7]?.trim() || '',
                            saveDate: cells[8]?.trim() || '',
                            allData: cells
                        };
                    }
                } else {
                    throw new Error('No data rows found in table tbody');
                }
            } else {
                // Try to extract from page content if no table
                console.log('⚠️ No table found, extracting from page content...');
                const pageContent = await page.content();
                const pageText = await page.locator('body').innerText();

                result = {
                    pageContent: pageText.substring(0, 1000), // First 1000 chars
                    note: 'Table not found, extracted page content instead'
                };
            }
        } catch (e) {
            console.log('⚠️ Error extracting from table:', e.message);
            // Try to get page text as fallback
            try {
                const pageText = await page.locator('body').innerText();
                result = {
                    pageText: pageText.substring(0, 2000),
                    error: e.message,
                    note: 'Extracted page text as fallback'
                };
            } catch (e2) {
                result = {
                    error: e.message,
                    note: 'Could not extract data'
                };
            }
        }

        await page.waitForTimeout(1200);
        const bodyForFawry = await page.locator('body').innerText().catch(() => '');
        const patchedFawry = extractLikelyFawryCodeFromDtResult(result, bodyForFawry);
        if (patchedFawry && (isBadFawryCell(result.fawryCode) || String(result.fawryCode).trim() !== patchedFawry)) {
            console.log('🔧 استكمال كود فوري من احتياط (جدول/نص):', patchedFawry);
            result.fawryCode = patchedFawry;
            if (Array.isArray(result.allData) && result.allData.length > 2) {
                const copy = [...result.allData];
                copy[2] = patchedFawry;
                result.allData = copy;
            }
        }

        if (!getFinalFawryCodeFromDtResult(result, bodyForFawry)) {
            try {
                console.log('🔄 احتياط جذري: فتح قائمة الأكواد /fdtc وقراءة نص أوسع (سيرفرات بعيدة عن مصر)...');
                await page.goto('https://eksc.usc.edu.eg/fdtc', { waitUntil: 'domcontentloaded', timeout: 90000 });
                await page.waitForTimeout(6000);
                await page.waitForSelector('table tbody', { timeout: 25000 }).catch(() => { });
                const bodyWide = await page.locator('body').innerText().catch(() => '');
                result.pageText = (result.pageText || '') + '\n' + bodyWide.substring(0, 12000);
                result.note = (result.note || '') + ' | fdtc-list-fallback';
                const lateCode = extractLikelyFawryCodeFromDtResult(result, bodyWide);
                if (lateCode && isBadFawryCell(result.fawryCode)) {
                    console.log('🔧 كود فوري من صفحة القائمة:', lateCode);
                    result.fawryCode = lateCode;
                }
            } catch (fbErr) {
                console.log('⚠️ احتياط /fdtc:', fbErr.message);
            }
        }

        console.log('✅ Extracted result:', JSON.stringify(result, null, 2));

        await browser.close();
        return result;

    } catch (error) {
        console.log('❌ Fatal Error:', error);
        // await browser.close(); // Don't close immediately on error to debug? No, keep it clean.
        await browser.close();
        throw error;
    }
}

// =====================================================
// Electronic Payment Automation (USC payment.usc.edu.eg)
// =====================================================

// دالة الاستعلام واستخراج الرقم المرجعي لفوري من بوابة "طلباتي وإيصالاتي"
// دالة إتمام اختيار الدفع في فوري واستخراج الرقم المرجعي مباشرة من شاشة فوري
function isValidFawryRef(val, nationalID, phone) {
    if (!val) return false;
    const digits = String(val).trim().replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 12) return false;
    if (digits.startsWith('2024') || digits.startsWith('2025') || digits.startsWith('2026')) return false;
    const cleanNID = String(nationalID || '').trim();
    const cleanPhone = String(phone || '').trim();
    if (cleanNID && (digits === cleanNID || cleanNID.includes(digits))) return false;
    if (cleanPhone && (digits === cleanPhone || cleanPhone.includes(digits))) return false;
    return true;
}

// دالة إتمام اختيار الدفع في فوري واستخراج الرقم المرجعي مباشرة من الشبكة أو نافذة فوري
async function triggerFawryModalConfirm(page, nationalID, phone) {
    let capturedRef = '';

    let confirmSubmitted = false;

    // دالة مساعدة دقيقة للبحث عن الرقم المرجعي لفوري
    const extractRefFromText = (text) => {
        if (!text) return null;
        const m =
            text.match(/رقم\s*الطلب\s*[:\-]?\s*([0-9]{8,12})/i) ||
            text.match(/الرقم\s*المرجعي\s*(?:لفوري)?\s*[:\-]?\s*([0-9]{8,12})/i) ||
            text.match(/كود\s*السداد\s*[:\-]?\s*([0-9]{8,12})/i) ||
            text.match(/رقم\s*المرجع\s*[:\-]?\s*([0-9]{8,12})/i) ||
            text.match(/Reference\s*(?:No|Number|Code)?\s*[:\-]?\s*([0-9]{8,12})/i) ||
            text.match(/إدفع\s*طلبك\s*باستخدام\s*رقم\s*الطلب[\s\S]*?([0-9]{8,12})/i) ||
            text.match(/\b(96[0-9]{8})\b/);
        if (m && m[1] && isValidFawryRef(m[1], nationalID, phone)) {
            return m[1].trim();
        }
        return null;
    };

    // 1. فحص فوري: هل الرقم المرجعي موجود بالفعل على الصفحة الحالية قبل أي شيء؟
    // (يحدث هذا إذا كان الطلب منشأ مسبقاً أو تم الانتقال مباشرة لصفحة في انتظار الدفع في فوري)
    try {
        const initialText = await page.locator('body').innerText().catch(() => '');
        const directRef = extractRefFromText(initialText);
        if (directRef) {
            console.log(`[EP] 🎯 Fawry Reference Number ALREADY present on page: ${directRef}`);
            return directRef;
        }
    } catch { }

    // 2. مراقب الشبكة الفوري لالتقاط الرد من سيرفرات فوري حصراً بعد تأكيد وسيلة الدفع
    const responseHandler = async (response) => {
        try {
            if (!confirmSubmitted) return;
            const url = response.url().toLowerCase();
            if (url.includes('atfawry.com') || url.includes('fawry') || url.includes('payment') || url.includes('bill')) {
                const ct = response.headers()['content-type'] || '';
                if (ct.includes('application/json') || ct.includes('text/plain') || ct.includes('javascript') || ct.includes('html')) {
                    const text = await response.text().catch(() => '');
                    if (text && text.length < 80000) {
                        const m =
                            text.match(/"(?:fawryRefNumber|referenceNumber|billReference|paymentRef|merchantRefNum|refNumber|referenceNo|refNo|orderNumber|fawryRef)"\s*:\s*"?([0-9]{8,12})"?/i) ||
                            (url.includes('fawry/service') && text.match(/\b(96[0-9]{8})\b/));
                        if (m && m[1] && isValidFawryRef(m[1], nationalID, phone)) {
                            capturedRef = m[1].trim();
                            console.log(`[EP] 🎯 Captured Fawry Reference Number from network packet: ${capturedRef}`);
                        }
                    }
                }
            }
        } catch { }
    };
    page.on('response', responseHandler);

    try {
        // 3. الضغط على زر "ادفع عن طريق فوري" إذا كان ظاهراً
        const fawryBtn = page.locator('#fawry-pay, button:has-text("ادفع عن طريق فوري"), a:has-text("ادفع عن طريق فوري"), button:has-text("فوري"), a:has-text("فوري")').first();
        const fawryBtnVisible = await fawryBtn.isVisible({ timeout: 4000 }).catch(() => false);
        
        if (fawryBtnVisible) {
            await fawryBtn.scrollIntoViewIfNeeded().catch(() => {});
            await fawryBtn.click({ force: true });
            console.log('[EP] ✅ Clicked Fawry button on review page');
        } else {
            console.log('[EP] ℹ️ Fawry button not visible directly. Checking page content again...');
            const recheckText = await page.locator('body').innerText().catch(() => '');
            const refNow = extractRefFromText(recheckText);
            if (refNow) {
                console.log(`[EP] 🏆 Found reference directly on page: ${refNow}`);
                return refNow;
            }
        }

        // 4. محاولة العثور على إطار فوري (iframe)
        console.log('[EP] ⏳ Waiting for Fawry iframe modal to attach...');
        const iframeHandle = await page.waitForSelector('iframe[src*="atfawry.com"]', { timeout: 15000 }).catch(() => null);
        let fawryFrame = iframeHandle ? await iframeHandle.contentFrame() : null;
        if (!fawryFrame) {
            fawryFrame = page.frames().find(f => f.url().includes('atfawry.com')) || page;
        }

        // 5. انتظار تحميل شاشة الخيارات (AngularJS Template) واختيار "ادفع فورى"
        console.log('[EP] 🔘 Waiting for "ادفع فورى" in iframe...');
        const payFawryLabel = fawryFrame.locator('label[for="PMTMethodATFawryIN"], label:has-text("ادفع فورى"), label:has-text("ادفع فوري")').first();
        await payFawryLabel.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
        if (await payFawryLabel.isVisible().catch(() => false)) {
            await payFawryLabel.click({ force: true }).catch(() => {});
        }

        await fawryFrame.evaluate(() => {
            const radio = document.getElementById('PMTMethodATFawryIN') || document.querySelector('input[value="PayAtFawry"]');
            if (radio) {
                radio.checked = true;
                if (window.angular) {
                    angular.element(radio).triggerHandler('click');
                    angular.element(radio).triggerHandler('change');
                } else {
                    radio.dispatchEvent(new Event('change', { bubbles: true }));
                    radio.dispatchEvent(new Event('click', { bubbles: true }));
                }
            }
        }).catch(() => {});
        console.log('[EP] ✅ Selected "ادفع فورى"');

        // انتظار استقرار النموذج وتفعيل زر التأكيد
        await page.waitForTimeout(1000);

        // 6. الضغط على زر "تأكيد"
        console.log('[EP] 🔘 Clicking "تأكيد"...');
        confirmSubmitted = true;
        const confirmBtn = fawryFrame.locator('#billUploadFormConfBTN, button:has-text("تأكيد"), button:has-text("تاكيد")').first();
        await confirmBtn.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
        if (await confirmBtn.isVisible().catch(() => false)) {
            await confirmBtn.click({ force: true }).catch(() => {});
            console.log('[EP] ✅ Clicked "تأكيد" in Fawry modal');
        } else {
            await fawryFrame.evaluate(() => {
                const btn = document.getElementById('billUploadFormConfBTN') || document.querySelector('button[type="submit"], input[type="submit"]');
                if (btn) btn.click();
            }).catch(() => {});
            console.log('[EP] ℹ️ Attempted DOM click for confirm button');
        }

        // 7. مراقبة ظهور الرقم المرجعي (مهلة كافية حتى 20 ثانية)
        console.log('⏳ [EP] Waiting for Fawry reference number to resolve...');
        for (let w = 0; w < 22; w++) {
            if (capturedRef) return capturedRef;

            // فحص الإطارات والصفحة الأساسية
            for (const ctx of [fawryFrame, page, ...page.frames()]) {
                try {
                    const fText = await ctx.locator('body').innerText().catch(() => '');
                    const found = extractRefFromText(fText);
                    if (found) {
                        console.log(`[EP] 🏆 Fawry Reference Number extracted: ${found}`);
                        return found;
                    }
                } catch { }
            }

            // فحص رابط الصفحة في حال تم التحويل إليها
            try {
                const curUrl = page.url();
                if (curUrl.includes('/pay/')) {
                    const pageText = await page.locator('body').innerText().catch(() => '');
                    const found = extractRefFromText(pageText);
                    if (found) {
                        console.log(`[EP] 🏆 Fawry Reference Number extracted from pay URL redirect: ${found}`);
                        return found;
                    }
                }
            } catch { }

            await page.waitForTimeout(900);
        }
    } catch (e) {
        console.log(`[EP] ⚠️ triggerFawryModalConfirm warning: ${e.message}`);
    } finally {
        page.off('response', responseHandler);
    }

    return capturedRef || null;
}

// دالة الاستعلام واستخراج الرقم المرجعي لفوري من بوابة "طلباتي وإيصالاتي"
async function lookupReceiptsFromPortal(page, nationalID, phone, isRetry = false) {
    if (!nationalID || !phone) return null;
    const cleanNID = String(nationalID).trim();
    const cleanPhone = String(phone).trim();
    console.log(`📋 [EP-Receipts] Checking /receipts for NID: ${cleanNID}, Phone: ${cleanPhone}...`);

    try {
        await page.goto('https://payment.usc.edu.eg/receipts', { waitUntil: 'domcontentloaded', timeout: 20000 });

        const nidInput = page.locator('input#profileId, input[name="profileId"]').first();
        const mobileInput = page.locator('input#mobile, input[name="mobile"]').first();
        const submitBtn = page.locator('button[type="submit"], button:has-text("عرض الطلبات")').first();

        if (await nidInput.isVisible({ timeout: 5000 }).catch(() => false)) {
            await nidInput.fill(cleanNID);
            await mobileInput.fill(cleanPhone);

            await Promise.all([
                page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => { }),
                submitBtn.click()
            ]);
        }

        const bodyText = await page.locator('body').innerText().catch(() => '');
        if (bodyText.includes('لا توجد طلبات') || bodyText.includes('لم يتم العثور') || bodyText.includes('مفيش طلبات')) {
            console.log('[EP-Receipts] ℹ️ No receipts found.');
            return null;
        }

        // 1. فحص أعمدة الجدول بدقة
        const headers = await page.locator('table thead th').allInnerTexts().catch(() => []);
        let refColIndex = headers.findIndex(h => h.includes('المرجعي'));

        const rows = await page.locator('table tbody tr').all().catch(() => []);
        if (rows.length > 0) {
            for (const row of rows) {
                const cells = await row.locator('td').allInnerTexts().catch(() => []);

                // فحص عمود الرقم المرجعي
                const candidate = refColIndex >= 0 && cells[refColIndex] ? cells[refColIndex] : (cells[4] || '');
                const cClean = candidate.trim().replace(/\D/g, '');
                if (isValidFawryRef(cClean, cleanNID, cleanPhone)) {
                    console.log(`[EP-Receipts] 🎯 Found exact Fawry Reference Number: ${cClean}`);
                    return { referenceNumber: cClean, rawText: bodyText };
                }

                // فحص باقي الخلايا
                for (let i = cells.length - 1; i >= 0; i--) {
                    const cellDigits = cells[i].trim().replace(/\D/g, '');
                    if (isValidFawryRef(cellDigits, cleanNID, cleanPhone)) {
                        console.log(`[EP-Receipts] 🎯 Found valid Fawry ref from cell #${i}: ${cellDigits}`);
                        return { referenceNumber: cellDigits, rawText: bodyText };
                    }
                }

                // إذا كان الطلب بحالة "لم يكتمل" والرقم "—"، نضغط زر "فتح"
                if (!isRetry) {
                    const rowText = cells.join(' ');
                    if (rowText.includes('لم يكتمل') || candidate.includes('—') || candidate.includes('-')) {
                        const openLink = row.locator('a:has-text("فتح")').first();
                        if (await openLink.isVisible({ timeout: 1500 }).catch(() => false)) {
                            console.log('[EP-Receipts] ℹ️ Order is "لم يكتمل", navigating to "فتح" pay link...');
                            const href = await openLink.getAttribute('href').catch(() => null);
                            if (href) {
                                const targetUrl = href.startsWith('http') ? href : new URL(href, page.url()).href;
                                await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
                            } else {
                                await openLink.click({ force: true }).catch(() => {});
                            }
                            await page.waitForTimeout(1500);
                            const modalRef = await triggerFawryModalConfirm(page, cleanNID, cleanPhone);
                            if (modalRef) {
                                console.log(`[EP-Receipts] 🎯 Got reference number directly from Fawry modal: ${modalRef}`);
                                return { referenceNumber: modalRef, rawText: bodyText };
                            }
                            console.log('[EP-Receipts] ⏳ Waiting 3s for portal order status update...');
                            await page.waitForTimeout(3000);
                            return await lookupReceiptsFromPortal(page, nationalID, phone, true);
                        }
                    }
                }
            }
        }

        // 2. البحث بنمط Regex
        const regexPatterns = [
            /الرقم\s*المرجعي[\s\S]*?([0-9]{8,12})/i,
            /في\s*انتظار\s*الدفع[\s\S]*?([0-9]{8,12})/i,
            /كود\s*السداد[\s\S]*?([0-9]{8,12})/i,
            /([0-9]{8,12})\s*[\r\n\s]*\[?فتح\]?/i,
            /\b([98][0-9]{7,11})\b/
        ];

        for (const rx of regexPatterns) {
            const m = bodyText.match(rx);
            if (m && m[1] && isValidFawryRef(m[1], cleanNID, cleanPhone)) {
                console.log(`[EP-Receipts] 🎯 Found valid Fawry ref via regex: ${m[1].trim()}`);
                return { referenceNumber: m[1].trim(), rawText: bodyText };
            }
        }

        return null;
    } catch (e) {
        console.error('[EP-Receipts] Error during lookup:', e.message);
        return null;
    }
}

async function runElectronicPaymentAutomation(data) {
    const browser = await chromium.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--disable-gpu', '--disable-dev-shm-usage']
    });
    const context = await browser.newContext({
        viewport: { width: 1366, height: 768 },
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    });
    const page = await context.newPage();

    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(25000);

    try {
        // -------- الخطوة 1: الدخول المباشر للبوابة الرئيسية للتسجيل الفوري --------
        console.log('🌍 [EP] Step 1: Navigating directly to payment portal (https://payment.usc.edu.eg/)...');
        await page.goto('https://payment.usc.edu.eg/', { waitUntil: 'domcontentloaded', timeout: 35000 });

        // -------- الخطوة 2: اختيار الجهة (كلية التربية - دراسات عليا) --------
        console.log('📋 [EP] Step 2: Selecting faculty (كلية التربية - دراسات عليا)...');
        const facultySelect = page.locator('select#faculty, select[name="faculty"], select[data-faculty-select]').first();
        await facultySelect.waitFor({ state: 'visible', timeout: 15000 });

        let selectedFaculty = false;
        try {
            await facultySelect.selectOption('edu');
            selectedFaculty = true;
            console.log('[EP] ✅ Selected faculty by value="edu"');
        } catch {
            const facultyOpts = await facultySelect.locator('option').all();
            for (const opt of facultyOpts) {
                const text = (await opt.innerText()).trim();
                const val = await opt.getAttribute('value');
                if (text.includes('دراسات عليا') && text.includes('التربية')) {
                    await facultySelect.selectOption(val);
                    selectedFaculty = true;
                    console.log(`[EP] ✅ Selected faculty by text: "${text}" (${val})`);
                    break;
                }
            }
        }

        if (!selectedFaculty) {
            await facultySelect.selectOption({ label: 'كلية التربية (دراسات عليا)' }).catch(async () => {
                await facultySelect.selectOption({ index: 6 });
            });
        }
        await facultySelect.dispatchEvent('change').catch(() => { });

        // -------- الخطوة 2b: اختيار الخدمة (دبلوم) فور تحميل الخيارات --------
        console.log('📘 [EP] Step 2b: Selecting service (دبلوم (2026-2027))...');
        const serviceSelect = page.locator('select#service, select[name="service"], select[data-service-select]').first();
        await serviceSelect.waitFor({ state: 'visible', timeout: 15000 });

        // انتظار ذكي حتى تمتلئ الخيارات ديناميكياً بعد تغيير الكلية
        await page.waitForFunction(() => {
            const el = document.querySelector('select#service, select[name="service"]');
            return el && el.options && el.options.length > 1;
        }, { timeout: 6000 }).catch(() => { });

        let selectedService = false;
        try {
            await serviceSelect.selectOption('277');
            selectedService = true;
            console.log('[EP] ✅ Selected service by value="277"');
        } catch {
            const sOptions = await serviceSelect.locator('option').all();
            for (const opt of sOptions) {
                const text = (await opt.innerText()).trim();
                const val = await opt.getAttribute('value');
                if (text.includes('دبلوم') && (text.includes('2025') || text.includes('2026'))) {
                    await serviceSelect.selectOption(val);
                    selectedService = true;
                    console.log(`[EP] ✅ Selected service by text: "${text}" (${val})`);
                    break;
                }
            }
        }

        if (!selectedService) {
            await serviceSelect.selectOption({ index: 1 }).catch(() => { });
        }
        await serviceSelect.dispatchEvent('change').catch(() => { });

        // -------- الخطوة 3: تعبئة البيانات الشخصية --------
        console.log('✉️ [EP] Step 3: Filling user details...');
        const nameInput = page.locator('input#name, input[name="name"]').first();
        if (await nameInput.isVisible({ timeout: 3000 }).catch(() => false)) {
            await nameInput.fill(data.fullNameArabic || '');
        } else {
            const firstTxt = page.locator('input:not([type="hidden"]):not([disabled])').first();
            await firstTxt.fill(data.fullNameArabic || '');
        }

        const nidInput = page.locator('input#profileId, input[name="profileId"], input[maxlength="14"]').first();
        if (await nidInput.isVisible({ timeout: 3000 }).catch(() => false)) {
            await nidInput.fill(data.nationalID || '');
        } else {
            const textInputs = await page.locator('input:not([type="hidden"]):not([disabled])').all();
            if (textInputs[1]) await textInputs[1].fill(data.nationalID || '');
        }

        const mobileInput = page.locator('input#mobile, input[name="mobile"], input[maxlength="11"]').first();
        if (await mobileInput.isVisible({ timeout: 3000 }).catch(() => false)) {
            await mobileInput.fill(data.phone || '');
        } else {
            const textInputs = await page.locator('input:not([type="hidden"]):not([disabled])').all();
            if (textInputs[2]) await textInputs[2].fill(data.phone || '');
        }

        const emailInput = page.locator('input#email, input[name="email"], input[type="email"]').first();
        if (await emailInput.isVisible({ timeout: 3000 }).catch(() => false)) {
            await emailInput.fill(data.email || '');
        } else {
            const textInputs = await page.locator('input:not([type="hidden"]):not([disabled])').all();
            if (textInputs[3]) await textInputs[3].fill(data.email || '');
        }

        // -------- الخطوة 4: الضغط على "متابعة" والانتقال فوراً --------
        console.log('➡️ [EP] Step 4: Clicking متابعة...');
        const continueBtn = page.locator('button[type="submit"], button:has-text("متابعة"), input[value*="متابعة"]').first();
        await continueBtn.scrollIntoViewIfNeeded().catch(() => {});

        await Promise.all([
            page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => { }),
            continueBtn.click()
        ]);

        // التحقق مما إذا كان الطلب مسجلاً مسبقاً في رسائل التنبيه بالموقع
        const errorAlert = await page.locator('.alert:not(.alert-info), .error, .text-danger, .invalid-feedback').first().innerText().catch(() => '');
        if (errorAlert && (errorAlert.includes('مسجل مسبقاً') || errorAlert.includes('يوجد طلب') || errorAlert.includes('مسبقا'))) {
            console.log(`[EP] ℹ️ Order reported already registered by site: "${errorAlert.trim()}". Checking receipts directly...`);
            const existingReceipt = await lookupReceiptsFromPortal(page, data.nationalID, data.phone);
            if (existingReceipt && existingReceipt.referenceNumber) {
                await browser.close().catch(() => { });
                return {
                    orderNumber: existingReceipt.referenceNumber,
                    referenceNumber: existingReceipt.referenceNumber,
                    entity: 'كلية التربية (دراسات عليا)',
                    serviceType: 'دبلوم (2026-2027)',
                    email: data.email,
                    nationalID: data.nationalID,
                    name: data.fullNameArabic,
                    mobile: data.phone,
                    status: 'NEW',
                    rawText: existingReceipt.rawText ? existingReceipt.rawText.substring(0, 3000) : ''
                };
            }
        }

        // -------- الخطوة 5: تأكيد اختيار فوري واستخراج الرقم المرجعي فوراً --------
        console.log('💳 [EP] Triggering Fawry modal confirmation on review page...');
        const modalRef = await triggerFawryModalConfirm(page, data.nationalID, data.phone);
        if (modalRef) {
            console.log(`[EP] 🏆 Got reference directly from Fawry: ${modalRef}`);
            await browser.close().catch(() => { });
            return {
                orderNumber: modalRef,
                referenceNumber: modalRef,
                entity: 'كلية التربية (دراسات عليا)',
                serviceType: 'دبلوم (2026-2027)',
                email: data.email,
                nationalID: data.nationalID,
                name: data.fullNameArabic,
                mobile: data.phone,
                status: 'NEW',
                rawText: `الرقم المرجعي الصادر من فوري: ${modalRef}`
            };
        }

        // -------- الخطوة 6: حل احتياطي سريع عبر /receipts إذا تعذر التقاطه من المودال --------
        console.log('📋 [EP] Fallback: Checking /receipts to extract Fawry Reference Number...');
        const newlyCreatedReceipt = await lookupReceiptsFromPortal(page, data.nationalID, data.phone);

        let referenceNumber = '';
        if (newlyCreatedReceipt && newlyCreatedReceipt.referenceNumber) {
            referenceNumber = newlyCreatedReceipt.referenceNumber;
            console.log(`[EP] 🏆 Success! Extracted Fawry Reference Number from receipts fallback: ${referenceNumber}`);
        }

        let fullBodyText = '';
        try {
            fullBodyText = await page.locator('body').innerText().catch(() => '');
        } catch { }

        await browser.close().catch(() => { });

        if (!referenceNumber) {
            console.error('[EP] ❌ Failed to extract Fawry Reference Number. Full text preview:', fullBodyText.substring(0, 500));
            throw new Error('لم يتم استخراج الرقم المرجعي لفوري من بوابة الدفع. يرجى إعادة المحاولة.');
        }

        console.log(`[EP] ✅ Final Fawry Reference Number: ${referenceNumber}`);

        return {
            orderNumber: referenceNumber,
            referenceNumber: referenceNumber,
            entity: 'كلية التربية (دراسات عليا)',
            serviceType: 'دبلوم (2026-2027)',
            email: data.email,
            nationalID: data.nationalID,
            name: data.fullNameArabic,
            mobile: data.phone,
            status: 'NEW',
            rawText: fullBodyText.substring(0, 3000)
        };
    } catch (error) {
        console.error('[EP] ❌ Fatal Error:', error);
        await browser.close().catch(() => { });
        throw error;
    }
}

app.get('/api/digital-transformation/cuit-health', async (req, res) => {
    res.json(await checkReachable());
});

app.get('/api/automation-health', (req, res) => {
    const enc = automationCrypto.isEnabled();
    res.json({
        ok: true,
        dtApi: DT_SERVER_META_BASE.dtApi,
        buildTag: DT_BUILD_TAG,
        payloadEncryption: enc,
        cryptoHint: enc
            ? null
            : 'false = السيرفر لا يفك التشفير — أضف AUTOMATION_RSA_PRIVATE_KEY_B64 في HF Secrets ثم Factory Rebuild. افتح هذا المسار بعد كل نشر للتحقق.',
        hint: 'إذا لم يتطابق buildTag مع آخر نشر، حدّث الـ Space وأعد البناء (Rebuild) وليس Restart فقط.'
    });
});

// =====================================================
// NEW: WhatsApp Wapilot API Proxy & Notifications
// =====================================================
const https = require('https');

function normalizeWhatsAppNumber(num) {
    let clean = String(num || '').trim().replace(/[^\d+]/g, '');
    if (clean.startsWith('+')) {
        clean = clean.slice(1);
    }
    // If it starts with 0 and has 11 digits (e.g. 01012345678)
    if (clean.startsWith('0') && clean.length === 11) {
        clean = '20' + clean.slice(1);
    }
    // If it starts with 1 and has 10 digits (e.g. 1012345678)
    if (clean.startsWith('1') && clean.length === 10) {
        clean = '20' + clean;
    }
    return clean;
}

function callWapilotApi(endpoint, token, method = 'GET', body = null) {
    return new Promise((resolve, reject) => {
        const url = `https://api.wapilot.net/api/v2/${endpoint}`;
        const u = new URL(url);
        const options = {
            hostname: u.hostname,
            path: u.pathname + u.search,
            method: method,
            headers: {
                'token': token,
                'Content-Type': 'application/json'
            }
        };

        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', (chunk) => {
                data += chunk;
            });
            res.on('end', () => {
                try {
                    resolve(JSON.parse(data));
                } catch (e) {
                    resolve({ success: false, raw: data, error: 'Invalid JSON response from Wapilot' });
                }
            });
        });

        req.on('error', (err) => {
            reject(err);
        });

        if (body) {
            req.write(JSON.stringify(body));
        }
        req.end();
    });
}

/**
 * Middleware: Verify Firebase Bearer ID Token.
 * Allows access to authenticated users (admin or student).
 */
async function requireAdminOrSelf(req, res, next) {
    if (!firebaseAutomationAuthReady || !admin.apps || admin.apps.length === 0) {
        return next();
    }
    if (process.env.AUTOMATION_SKIP_AUTH === '1') {
        return next();
    }
    const authHeader = req.headers.authorization || '';
    const m = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!m || !m[1]) {
        return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول.' });
    }
    try {
        const decoded = await admin.auth().verifyIdToken(m[1]);
        req.user = decoded; // { uid, email, ... }
        req.idToken = m[1];
        return next();
    } catch (e) {
        return res.status(401).json({ success: false, error: 'رمز الدخول غير صالح أو منتهٍ.' });
    }
}

async function getWapilotCredentials(reqBody) {
    let prefs = {};
    if (firebaseAutomationAuthReady && admin.apps && admin.apps.length > 0) {
        try {
            const prefsSnap = await readSiteDoc(admin.firestore(), 'config/adminPreferences');
            prefs = prefsSnap.exists ? prefsSnap.data() : {};
        } catch (e) {
            console.error('Error fetching adminPrefs in backend:', e);
        }
    }
    const token = reqBody?.token || reqBody?.wapilotToken || prefs.wapilotToken || 'QgIkuHYc5lJh5sh1d1GkvwYh0MT5jSBL9Qa6VZw21W';
    const instanceId = reqBody?.instanceId || reqBody?.wapilotInstanceId || prefs.wapilotInstanceId;
    return { token, instanceId };
}

// 1. Get available WhatsApp instances
app.post('/api/whatsapp/instances', requireAutomationAdmin, async (req, res) => {
    try {
        const { token } = await getWapilotCredentials(req.body);
        if (!token) {
            return res.status(400).json({ success: false, error: 'مفتاح الـ API مطلوب.' });
        }
        const data = await callWapilotApi('instances', token, 'GET');
        return res.json(data);
    } catch (error) {
        console.error('[WhatsApp] Instances error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// 2. Get connection status of an instance
app.post('/api/whatsapp/status', requireAutomationAdmin, async (req, res) => {
    try {
        const { token, instanceId } = await getWapilotCredentials(req.body);
        if (!token || !instanceId) {
            return res.status(400).json({ success: false, error: 'مفتاح الـ API ومعرف الجلسة مطلوبان.' });
        }
        const data = await callWapilotApi(`instances/${instanceId}/status`, token, 'GET');
        return res.json(data);
    } catch (error) {
        console.error('[WhatsApp] Status error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// 3. Get connection QR code of an instance
app.post('/api/whatsapp/qr-code', requireAutomationAdmin, async (req, res) => {
    try {
        const { token, instanceId } = await getWapilotCredentials(req.body);
        if (!token || !instanceId) {
            return res.status(400).json({ success: false, error: 'مفتاح الـ API ومعرف الجلسة مطلوبان.' });
        }
        const data = await callWapilotApi(`instances/${instanceId}/qr-code`, token, 'GET');
        return res.json(data);
    } catch (error) {
        console.error('[WhatsApp] QR Code error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// 4. Start instance session
app.post('/api/whatsapp/start', requireAutomationAdmin, async (req, res) => {
    try {
        const { token, instanceId } = await getWapilotCredentials(req.body);
        if (!token || !instanceId) {
            return res.status(400).json({ success: false, error: 'مفتاح الـ API ومعرف الجلسة مطلوبان.' });
        }
        const data = await callWapilotApi(`instances/${instanceId}/start`, token, 'POST');
        return res.json(data);
    } catch (error) {
        console.error('[WhatsApp] Start session error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// 5. Logout instance session
app.post('/api/whatsapp/logout', requireAutomationAdmin, async (req, res) => {
    try {
        const { token, instanceId } = await getWapilotCredentials(req.body);
        if (!token || !instanceId) {
            return res.status(400).json({ success: false, error: 'مفتاح الـ API ومعرف الجلسة مطلوبان.' });
        }
        const data = await callWapilotApi(`instances/${instanceId}/logout`, token, 'POST');
        return res.json(data);
    } catch (error) {
        console.error('[WhatsApp] Logout session error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// 6. Send direct text message
app.post('/api/whatsapp/send-message', requireAutomationAdmin, async (req, res) => {
    const { chatId, text } = req.body;
    if (!chatId || !text) {
        return res.status(400).json({ success: false, error: 'البيانات المدخلة غير كاملة.' });
    }
    try {
        const { token, instanceId } = await getWapilotCredentials(req.body);
        if (!token || !instanceId) {
            return res.status(400).json({ success: false, error: 'مفتاح الـ API ومعرف الجلسة غير مهيأين.' });
        }
        const cleanChatId = normalizeWhatsAppNumber(chatId);
        const data = await callWapilotApi(`${instanceId}/send-message`, token, 'POST', {
            chat_id: cleanChatId,
            text: text
        });
        return res.json(data);
    } catch (error) {
        console.error('[WhatsApp] Send message error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// 7. Send automated status notifications (highly secure, no token exposed)
app.post('/api/whatsapp/notify', requireAdminOrSelf, async (req, res) => {
    const { requestId, serviceId, status } = req.body;
    if (!requestId || !serviceId || !status) {
        return res.status(400).json({ success: false, error: 'بيانات الطلب والحالة مطلوبة.' });
    }

    try {
        // Firebase Auth UID
        const uid = req.user ? req.user.uid : null;

        // Check if user is admin
        let isAdmin = false;
        if (firebaseAutomationAuthReady && admin.apps && admin.apps.length > 0 && uid) {
            const adminSnap = await readSiteDoc(admin.firestore(), `admins/${uid}`, req.idToken);
            isAdmin = adminSnap.exists && adminSnap.data()?.isAdmin === true;
        } else if (!firebaseAutomationAuthReady || !admin.apps || admin.apps.length === 0) {
            // Dev environment fallback
            isAdmin = true;
        }

        // Fetch admin preferences for Wapilot settings
        let prefs = {};
        if (firebaseAutomationAuthReady && admin.apps && admin.apps.length > 0) {
            const prefsSnap = await readSiteDoc(admin.firestore(), 'config/adminPreferences');
            prefs = prefsSnap.exists ? prefsSnap.data() : {};
        }

        const token = prefs.wapilotToken || req.body.wapilotToken || 'QgIkuHYc5lJh5sh1d1GkvwYh0MT5jSBL9Qa6VZw21W';
        const instanceId = prefs.wapilotInstanceId || req.body.wapilotInstanceId;
        const globalEnabled = prefs.wapilotEnabled !== false && req.body.wapilotEnabled !== false;

        // التحقق من وجود بيانات الاتصال الأساسية
        if (!token || !instanceId) {
            return res.json({ success: false, code: 'MISSING_CREDENTIALS', message: 'الرجاء إعداد Wapilot Token و Instance ID من لوحة تحكم الواتساب أولاً.' });
        }

        // جلب إعدادات القوالب لكل خدمة
        const serviceReplies = prefs.serviceReplies || req.body.serviceReplies || {};
        const serviceConfig = serviceReplies[serviceId] || {};

        // اختيار القالب المناسب حسب الحالة
        let template = '';
        if (status === 'pending') {
            template = serviceConfig.pendingTemplate || '';
        } else if (status === 'submitted') {
            template = serviceConfig.submittedTemplate || '';
        } else if (status === 'completed') {
            template = serviceConfig.completedTemplate || '';
        } else if (status === 'rejected') {
            template = serviceConfig.rejectedTemplate || '';
        } else if (status === 'receipt_sent') {
            template = serviceConfig.receiptSentTemplate || '';
        }

        if (!template || !template.trim()) {
            return res.json({ success: false, code: 'NO_TEMPLATE', message: `لا يوجد قالب رسالة مهيأ لهذه الحالة (${status}).` });
        }

        // Fetch student details
        let whatsappNumber = req.body.whatsappNumber || '';
        let studentName = req.body.studentName || '';
        let nationalID = req.body.nationalID || '';
        let address = req.body.address || '';

        if (firebaseAutomationAuthReady && admin.apps && admin.apps.length > 0) {
            // Fetch request data
            const requestSnap = await readSiteDoc(admin.firestore(), `serviceRequests_${serviceId}/${requestId}`, req.idToken);
            if (requestSnap.exists) {
                const requestData = requestSnap.data();
                // Security check: must be admin or the request owner
                if (!isAdmin && requestData.studentId !== uid) {
                    return res.status(403).json({ success: false, error: 'غير مصرح لك بإرسال تنبيه لهذا الطلب.' });
                }
                const studentSnap = await readSiteDoc(admin.firestore(), `students/${requestData.studentId}`, req.idToken);
                if (studentSnap.exists) {
                    const studentData = studentSnap.data();
                    whatsappNumber = studentData.whatsappNumber || whatsappNumber;
                    studentName = studentData.fullNameArabic || studentName;
                    nationalID = studentData.nationalID || nationalID;
                    address = studentData.address || address;
                }
            }
        }

        if (!whatsappNumber) {
            return res.status(400).json({ success: false, error: 'رقم واتساب الطالب غير مسجل.' });
        }

        // Normalize phone number
        const cleanNumber = normalizeWhatsAppNumber(whatsappNumber);

        // Service names static lookup
        const servicesMap = {
            '1': 'سجل بياناتك',
            '2': 'العميل المميز',
            '3': 'شحن الكتب الدراسية',
            '4': 'دفع المصروفات الدراسية',
            '5': 'حل وتسليم تكليفات',
            '6': 'شهادات اونلاين',
            '7': 'التقديم علي التحول الرقمي',
            '8': 'المراجعة النهائية',
            '9': 'مشروع التخرج',
            '10': 'استخراج شهادة التخرج',
            '11': 'استلام و شحن التحول الرقمي'
        };
        const serviceNameAr = req.body.serviceName || servicesMap[serviceId] || `خدمة رقم ${serviceId}`;

        // Status names lookup
        const statusLabels = {
            'pending': 'قيد الانتظار',
            'submitted': 'تم التقديم',
            'receipt_sent': 'تم إرسال الإيصال',
            'completed': 'مكتمل',
            'rejected': 'مرفوض'
        };
        const statusLabel = statusLabels[status] || status;

        // Replace placeholders
        let messageText = template;
        const placeholders = {
            '{name}': studentName,
            '{service}': serviceNameAr,
            '{status}': statusLabel,
            '{id}': requestId,
            '{nationalId}': nationalID,
            '{address}': address
        };
        for (const [key, val] of Object.entries(placeholders)) {
            messageText = messageText.replace(new RegExp(key.replace(/[{}]/g, '\\$&'), 'g'), val || '');
        }

        // Send message
        const result = await callWapilotApi(`${instanceId}/send-message`, token, 'POST', {
            chat_id: cleanNumber,
            text: messageText
        });

        return res.json({ success: true, result });
    } catch (error) {
        console.error('[WhatsApp] Auto notify error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// Local Document OCR Data Extraction using Python easyocr
app.post('/api/extract-data', async (req, res) => {
    const fs = require('fs');
    const path = require('path');
    const { exec } = require('child_process');
    const os = require('os');

    const { base64Image, mimeType } = req.body;
    if (!base64Image) {
        return res.status(400).json({ success: false, error: 'لم يتم إرسال الصورة.' });
    }

    // 1. Create a temp file path
    const tempDir = os.tmpdir();
    const ext = mimeType === 'application/pdf' ? 'pdf' : 'jpg';
    const tempFileName = `ocr_upload_${Date.now()}_${Math.random().toString(36).substring(2, 9)}.${ext}`;
    const tempFilePath = path.join(tempDir, tempFileName);

    try {
        // 2. Clean base64 and write to temp file
        const cleanBase64 = base64Image.replace(/^data:image\/\w+;base64,/, "").replace(/^data:application\/pdf;base64,/, "");
        fs.writeFileSync(tempFilePath, Buffer.from(cleanBase64, 'base64'));

        // 3. Run Python OCR script
        // Note: On Windows, use 'python', on Linux/Render use 'python3'
        const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
        const scriptPath = path.join(__dirname, 'scripts', 'ocr_extract.py');
        const command = `"${pythonCmd}" "${scriptPath}" "${tempFilePath}"`;

        console.log(`[OCR] Running local OCR command: ${command}`);

        exec(command, { 
            maxBuffer: 1024 * 1024 * 5,
            env: { 
                ...process.env, 
                PYTHONIOENCODING: 'utf-8',
                OPENBLAS_NUM_THREADS: '1',
                MKL_NUM_THREADS: '1',
                OMP_NUM_THREADS: '1'
            }
        }, (error, stdout, stderr) => {
            // Always clean up the temp file first
            try {
                if (fs.existsSync(tempFilePath)) {
                    fs.unlinkSync(tempFilePath);
                }
            } catch (cleanupErr) {
                console.error('[OCR] Temp file cleanup error:', cleanupErr);
            }

            // Try to parse stdout JSON first, even if exit code is non-zero (controlled Python errors)
            try {
                const text = stdout.trim();
                const braceStart = text.indexOf('{');
                const braceEnd = text.lastIndexOf('}');
                if (braceStart !== -1 && braceEnd !== -1) {
                    const jsonStr = text.substring(braceStart, braceEnd + 1);
                    const result = JSON.parse(jsonStr);
                    if (result.error) {
                        return res.status(400).json({ success: false, error: result.error, rawText: result.rawText });
                    }
                    return res.json(result);
                }
            } catch (parseErr) {
                console.error('[OCR] Inline JSON parse error:', parseErr);
            }

            if (error) {
                console.error('[OCR] Python script error:', error, stderr);
                try {
                    fs.writeFileSync(path.join(__dirname, 'ocr_debug.txt'), 
                        `COMMAND: ${command}\n\nSTDOUT:\n${stdout}\n\nSTDERR:\n${stderr}\n\nERROR:\n${error.message}`
                    );
                } catch (logErr) {
                    console.error('[OCR] Failed to write debug log:', logErr);
                }
                return res.status(500).json({ 
                    success: false, 
                    error: `فشل التحليل المحلي: ${error.message || stderr}. تم كتابة التفاصيل في ملف ocr_debug.txt.` 
                });
            }

            return res.status(500).json({
                success: false,
                error: 'لم يرجع برنامج الاستخراج أي مخرجات صالحة.'
            });
        });

    } catch (err) {
        console.error('[OCR] Handler error:', err);
        // Ensure cleanup in case of crash
        try {
            if (fs.existsSync(tempFilePath)) {
                fs.unlinkSync(tempFilePath);
            }
        } catch (_) {}
        return res.status(500).json({ success: false, error: err.message });
    }
});

const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || '0.0.0.0';
app.listen(PORT, HOST, () => {
    console.log(`🤖 AI Automation Service running on http://${HOST}:${PORT}`);
    console.log(
        `📌 التحول الرقمي — dtApi=${DT_SERVER_META_BASE.dtApi} build=${DT_BUILD_TAG} | تحقق: GET /api/automation-health — إن لم يظهر هذا السطر فالخادم نسخة قديمة.`
    );
});
