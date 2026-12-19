import type { ServiceRequest, StudentData } from '../types';
import {
  getDigitalTransformationCodeByRequest,
  getDigitalTransformationCodesByStudent,
  saveDigitalTransformationCode
} from '../services/firebaseService';
import { cuitRequestSpec, reusableCuitAccount } from '../modules/digitalTransformation/domain/cuitApplication';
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
  /** The request's own id on the site; one account can hold several requests (e.g. a module retake). */
  cuitRequestId?: string;
  cuitAppointments?: string[];
  cuitBookedAt?: string;
  fawryCode?: string;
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

/**
 * Registers the student (or reuses the account from their earlier request), places the request and books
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
    const profileAddress = student?.address;
    const parts = profileAddress && typeof profileAddress === 'object' ? profileAddress : null;
    const applicant = {
      fullNameEnglish: rd.full_name_english || student?.vehicleNameEnglish || student?.fullNameEnglish || '',
      nationalID: rd.national_id || student?.nationalID || '',
      phone: rd.whatsapp_number || student?.whatsappNumber || '',
      address: parts
        ? [parts.building, parts.street, parts.city].filter(Boolean).join(' ')
        : String(profileAddress || ''),
      governorate: parts?.governorate || ''
    };

    const record: CuitRecord = { ...(await getCuitRecord(requestId)) };
    const save = async (patch: CuitRecord) => {
      Object.assign(record, patch);
      await saveDigitalTransformationCode({
        ...patch,
        requestId,
        studentId: request.studentId || '',
        fullNameArabic: rd.full_name_arabic || student?.fullNameArabic || '',
        fullNameEnglish: applicant.fullNameEnglish,
        phone: applicant.phone
      });
    };

    if (record.cuitBookedAt) return record.cuitAppointments || [];
    const spec = cuitRequestSpec(rd);
    if (!record.cuitAccessCode && request.studentId) {
      const account = reusableCuitAccount(await getDigitalTransformationCodesByStudent(request.studentId), requestId);
      if (account) {
        onProgress('الطالب عنده حساب على موقع التحول الرقمي، هندخل بيه…');
        await save(account);
      }
    }
    // A reused account may have no mailbox password; it logs in with its access code and needs no mailbox.
    if (!record.cuitAccessCode && (!record.cuitEmail || !record.cuitMailPassword)) {
      onProgress('جاري إنشاء إيميل للطالب…');
      const box = await callStep<{ email: string; mailPassword: string }>('mailbox', requestId);
      await save({ cuitEmail: box.email, cuitMailPassword: box.mailPassword });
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
      onProgress(spec.retakeModules ? 'جاري تقديم طلب إعادة المواد…' : 'جاري اختيار الاختبارات وتقديم الطلب…');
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
): Promise<{ code: string; siteStatus: string }> {
  return once(requestId, async () => {
    if (record.fawryCode) return { code: record.fawryCode, siteStatus: '' };
    const { paymentCode, siteStatus } = await callStep<{ paymentCode: string; siteStatus: string }>('payment', requestId, {
      email: record.cuitEmail,
      accessCode: record.cuitAccessCode,
      siteRequestId: record.cuitRequestId
    });
    if (paymentCode) await saveDigitalTransformationCode({ requestId, fawryCode: paymentCode });
    return { code: paymentCode, siteStatus };
  });
}
