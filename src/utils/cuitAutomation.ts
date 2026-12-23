import type { ServiceRequest, StudentData } from '../types';
import {
  getDigitalTransformationCodeByRequest,
  getDigitalTransformationCodesByStudent,
  saveDigitalTransformationCode
} from '../services/firebaseService';
import { cuitRequestSpec, newAccountPatch, reusableCuitAccount, usableFawryCode } from '../modules/digitalTransformation/domain/cuitApplication';
import { ownCuitAccount } from '../modules/digitalTransformation/domain/ownAccount';
import {
  automationApiMissingMessage,
  getAutomationApiBaseUrl,
  getAutomationAuthHeaders,
  parseAutomationApiJsonResponse,
  prepareAutomationPostBody
} from './automationApi';

/** What we keep for a student on the new site (cuit.scu.eg), in the admin-only digitalTransformationCodes doc. */
export interface CuitRecord {
  cuitEmail?: string;
  cuitMailPassword?: string;
  cuitAccessCode?: string;
  /** An account the admin gave from the dashboard; it is used instead of the one in the student's form. */
  cuitNewEmail?: string;
  cuitPreviousAccounts?: Partial<CuitRecord>[];
  /** The request's own id on the site; one account can hold several requests (e.g. a module retake). */
  cuitRequestId?: string;
  cuitAppointments?: string[];
  cuitBookedAt?: string;
  fawryCode?: string;
  /** Fawry drops an unpaid code after a few hours; after this time a new one is issued. */
  fawryCodeExpiresAt?: string;
  /** What the student pays at Fawry, with its fee, e.g. "928.36". */
  fawryAmount?: string;
}

const STEP_TIMEOUT_MS = 480_000;
const inProgress = new Set<string>();

async function callStep<T>(step: string, requestId: string, data: Record<string, unknown> = {}): Promise<T> {
  const apiBase = getAutomationApiBaseUrl();
  if (!apiBase) throw new Error(automationApiMissingMessage());
  const { body, sessionAesKey } = await prepareAutomationPostBody(apiBase, { step, requestId, ...data });
  let response: Response;
  try {
    response = await fetch(`${apiBase}/api/digital-transformation/cuit`, {
      method: 'POST',
      headers: await getAutomationAuthHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(STEP_TIMEOUT_MS)
    });
  } catch {
    throw new Error('خادم الأتمتة لا يرد. جرّب مرة أخرى وسيكمل من آخر خطوة محفوظة.');
  }
  if (!(response.headers.get('content-type') || '').includes('application/json')) {
    throw new Error(`خادم الأتمتة رد برد غير متوقع (HTTP ${response.status}).`);
  }
  const result = await parseAutomationApiJsonResponse<{ success?: boolean; error?: string; data?: T }>(
    await response.json(),
    sessionAesKey
  );
  if (!response.ok || !result.success || !result.data) {
    throw new Error(result.error || `خطأ HTTP ${response.status} من خادم الأتمتة`);
  }
  return result.data;
}

/** Stops a second click from running the same student twice. */
async function once<T>(requestId: string, task: () => Promise<T>): Promise<T> {
  if (inProgress.has(requestId)) throw new Error('الطلب ده شغال عليه دلوقتي، استنى لما يخلص.');
  inProgress.add(requestId);
  try {
    return await task();
  } finally {
    inProgress.delete(requestId);
  }
}

export const getCuitRecord = (requestId: string): Promise<CuitRecord | null> =>
  getDigitalTransformationCodeByRequest(requestId);

const applicantOf = (request: ServiceRequest, student: StudentData | null) => {
  const rd = request.data || {};
  return {
    fullNameEnglish: rd.full_name_english || student?.vehicleNameEnglish || student?.fullNameEnglish || '',
    nationalID: rd.national_id || student?.nationalID || '',
    phone: rd.whatsapp_number || student?.whatsappNumber || ''
  };
};

/** Loads the request's saved account and returns it with a function that saves changes to both. */
async function openRecord(request: ServiceRequest, student: StudentData | null) {
  const requestId = request.id || '';
  const applicant = applicantOf(request, student);
  const record: CuitRecord = { ...(await getCuitRecord(requestId)) };
  const save = async (patch: CuitRecord) => {
    Object.assign(record, patch);
    await saveDigitalTransformationCode({
      ...patch,
      requestId,
      studentId: request.studentId || '',
      fullNameArabic: request.data?.full_name_arabic || student?.fullNameArabic || '',
      fullNameEnglish: applicant.fullNameEnglish,
      phone: applicant.phone
    });
  };
  return { applicant, record, save };
}

export type NewAccountResult = 'ready' | 'needsCode' | 'resetSent';

/**
 * Gives a request the account the admin typed, before applyOnCuit books with it.
 * With a password: logs in and places the request, and saves the account only once the site accepted it.
 * Without one: a new email is registered, which needs the code the student receives ('needsCode', then call again
 * with `code`); an email that already has an account gets the site's own reset link ('resetSent').
 */
export function setNewCuitAccount(
  request: ServiceRequest,
  student: StudentData | null,
  { email, password, code }: { email: string; password: string; code?: string }
): Promise<NewAccountResult> {
  const requestId = request.id || '';
  return once(requestId, async () => {
    const { applicant, record, save } = await openRecord(request, student);
    if (record.cuitBookedAt || record.fawryCode) {
      throw new Error('الطالب ده متقدم له قبل كده ومواعيده محجوزة، فمش هينفع نقدّم له مرة تانية.');
    }
    if (password) {
      const { siteRequestId } = await callStep<{ siteRequestId: string }>('request', requestId, {
        email,
        accessCode: password,
        ...cuitRequestSpec(request.data || {}),
        ownAccount: true
      });
      await save(newAccountPatch(record, { cuitEmail: email, cuitAccessCode: password }, siteRequestId));
      return 'ready';
    }
    const result = await callStep<{ accessCode?: string; needsCode?: boolean; resetSent?: boolean }>(
      code ? 'finishEmail' : 'startEmail',
      requestId,
      { ...applicant, email, code }
    );
    if (result.accessCode) {
      // Pressed again after the booking failed: the request already placed with this account is kept.
      const placed = record.cuitEmail === email ? record.cuitRequestId : '';
      await save(newAccountPatch(record, { cuitEmail: email, cuitAccessCode: result.accessCode }, placed));
      return 'ready';
    }
    return result.resetSent ? 'resetSent' : 'needsCode';
  });
}

/**
 * Registers the student (or uses their own account, or the one from their earlier request), places the request and books
 * the exam dates. Every result is saved before the next step starts, so running it again after a failure
 * continues with the same mailbox, account and site request.
 */
export function applyOnCuit(
  request: ServiceRequest,
  student: StudentData | null,
  onProgress: (message: string) => void
): Promise<string[]> {
  const requestId = request.id || '';
  return once(requestId, async () => {
    const rd = request.data || {};
    const { applicant, record, save } = await openRecord(request, student);

    if (record.cuitBookedAt) return record.cuitAppointments || [];
    const own = record.cuitNewEmail ? null : ownCuitAccount(rd);
    const spec = { ...cuitRequestSpec(rd), ownAccount: Boolean(own) };
    // Read again on every try until the request is placed, so a corrected email or code is picked up.
    if (own && !record.cuitRequestId) {
      onProgress('الطالب عنده حساب على المنصة، هندخل بيه ونشوف ناقصه إيه…');
      await save(own);
    }
    if (!record.cuitAccessCode && request.studentId) {
      onProgress('بنشوف الطالب متسجل عندنا قبل كده ولا لأ…');
      const account = reusableCuitAccount(await getDigitalTransformationCodesByStudent(request.studentId), requestId);
      if (account) {
        onProgress('الطالب عنده حساب على موقع التحول الرقمي، هندخل بيه…');
        await save(account);
      }
    }
    // A reused account may have no mailbox password; it logs in with its access code and needs no mailbox.
    // The server returns the saved mailbox if it still receives mail, and a new one if its domain has stopped.
    if (!record.cuitAccessCode) {
      onProgress('الطالب جديد، جاري تجهيز إيميل له…');
      const box = await callStep<{ email: string; mailPassword: string }>('mailbox', requestId, {
        email: record.cuitEmail,
        mailPassword: record.cuitMailPassword
      });
      if (box.email !== record.cuitEmail) await save({ cuitEmail: box.email, cuitMailPassword: box.mailPassword });
    }
    if (!record.cuitAccessCode) {
      onProgress('جاري تسجيل الطالب على موقع التحول الرقمي…');
      const { accessCode } = await callStep<{ accessCode: string }>('register', requestId, {
        ...applicant,
        email: record.cuitEmail,
        mailPassword: record.cuitMailPassword
      });
      await save({ cuitAccessCode: accessCode });
    }
    const login = { email: record.cuitEmail, accessCode: record.cuitAccessCode };
    if (!record.cuitRequestId) {
      onProgress(spec.retakeModules ? 'جاري تقديم طلب إعادة المواد…' : 'الحساب جاهز، بندخل بالإيميل والكود ونقدّم على الاختبارات…');
      const { siteRequestId } = await callStep<{ siteRequestId: string }>('request', requestId, { ...login, ...spec });
      await save({ cuitRequestId: siteRequestId });
    }
    onProgress('جاري حجز المواعيد…');
    const { appointments } = await callStep<{ appointments: string[] }>('book', requestId, {
      ...login,
      ...spec,
      siteRequestId: record.cuitRequestId
    });
    await save({ cuitAppointments: appointments, cuitBookedAt: new Date().toISOString() });
    return appointments;
  });
}

/** `code` is '' while the center has not opened the request for payment yet; `siteStatus` is the site's own wording. */
export function fetchCuitPaymentCode(
  requestId: string,
  record: CuitRecord
): Promise<{ code: string; siteStatus: string; expiresAt?: string; amount?: string }> {
  return once(requestId, async () => {
    const saved = usableFawryCode(record);
    if (saved) return { code: saved, siteStatus: '', expiresAt: record.fawryCodeExpiresAt, amount: record.fawryAmount };
    const { paymentCode, siteStatus, expiresAt = '', amount = '' } = await callStep<{
      paymentCode: string;
      siteStatus: string;
      expiresAt?: string;
      amount?: string;
    }>('payment', requestId, {
      email: record.cuitEmail,
      accessCode: record.cuitAccessCode,
      siteRequestId: record.cuitRequestId
    });
    if (paymentCode) {
      await saveDigitalTransformationCode({
        requestId,
        fawryCode: paymentCode,
        fawryCodeExpiresAt: expiresAt,
        fawryAmount: amount
      });
    }
    return { code: paymentCode, siteStatus, expiresAt, amount };
  });
}
