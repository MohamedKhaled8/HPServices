// What the dashboard sends to the cuit.scu.eg automation for one request. Pure: no Firebase, no network.
import { isRetakeChoice, retakeSiteLabels } from './retake.ts';

/** A student's account on cuit.scu.eg, as kept in a digitalTransformationCodes record. */
export interface CuitAccount {
  cuitEmail: string;
  cuitMailPassword?: string;
  cuitAccessCode: string;
}

interface CuitAccountRecord extends Partial<CuitAccount> {
  requestId?: string;
  cuitBookedAt?: string;
}

/**
 * An account the student already made through another of their requests, so a new request (such as a
 * module retake) logs in instead of registering again, which the site would refuse. Prefers one that booked.
 */
export function reusableCuitAccount(records: CuitAccountRecord[], requestId: string): CuitAccount | null {
  const usable = records.filter((r) => r.requestId !== requestId && r.cuitEmail && r.cuitAccessCode);
  const best = usable.find((r) => r.cuitBookedAt) || usable[0];
  return best
    ? { cuitEmail: best.cuitEmail!, cuitMailPassword: best.cuitMailPassword || '', cuitAccessCode: best.cuitAccessCode! }
    : null;
}

interface SavedAccount extends Partial<CuitAccount> {
  cuitNewEmail?: string;
  cuitRequestId?: string;
  cuitPreviousAccounts?: (Partial<CuitAccount> & { cuitRequestId?: string })[];
}

/**
 * What to save when the admin gives a request another account: the new account takes over, its email also shows in
 * the table's own column, and the account that was there before is kept.
 */
export function newAccountPatch(record: SavedAccount, account: CuitAccount, cuitRequestId = ''): SavedAccount {
  const { cuitEmail, cuitMailPassword = '', cuitAccessCode = '', cuitRequestId: oldRequestId = '' } = record;
  const replaced = cuitEmail && (cuitEmail !== account.cuitEmail || cuitAccessCode !== account.cuitAccessCode);
  return {
    cuitEmail: account.cuitEmail,
    cuitMailPassword: account.cuitMailPassword || '',
    cuitAccessCode: account.cuitAccessCode,
    cuitNewEmail: account.cuitEmail,
    cuitRequestId,
    ...(replaced && {
      cuitPreviousAccounts: [
        ...(record.cuitPreviousAccounts || []),
        { cuitEmail, cuitMailPassword, cuitAccessCode, cuitRequestId: oldRequestId }
      ]
    })
  };
}

/** The saved payment code while it can still be paid. Codes from the old site have no expiry and stay valid. */
export function usableFawryCode(
  record: { fawryCode?: string; fawryCodeExpiresAt?: string } | null | undefined,
  now: number = Date.now()
): string {
  const expiresAt = Date.parse(record?.fawryCodeExpiresAt || '');
  return record?.fawryCode && !(expiresAt <= now) ? record.fawryCode : '';
}

/** The payment code as the requests table shows it; an expired code says so. */
export function fawryCodeText(
  record: { fawryCode?: string; fawryCodeExpiresAt?: string } | null | undefined,
  now: number = Date.now()
): string {
  if (!record?.fawryCode) return '';
  return usableFawryCode(record, now) || `${record.fawryCode} (انتهى)`;
}

export interface CuitRequestSpec {
  /** Our training choice or retake language; the automation reads Arabic or English from it. */
  examLanguage: string;
  /** Only for a retake: the modules' labels on the site. Absent means all seven exams. */
  retakeModules?: string[];
}

export function cuitRequestSpec(data: Record<string, unknown>): CuitRequestSpec {
  const choice = data.exam_language ?? data.selectedExamLanguage;
  if (isRetakeChoice(choice)) {
    return { examLanguage: String(data.retake_language || ''), retakeModules: retakeSiteLabels(data.retake_modules) };
  }
  return { examLanguage: String(choice || '') };
}
