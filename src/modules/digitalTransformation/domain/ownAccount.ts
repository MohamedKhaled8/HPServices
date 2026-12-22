// The account a student already made on cuit.scu.eg, as they type it in the digital transformation form. Pure rules.
import type { CuitAccount } from './cuitApplication.ts';

/** Request fields that hold the student's own account; the table shows them in the account columns. */
export const OWN_ACCOUNT_KEYS = ['cuit_account_email', 'cuit_account_code'] as const;

/** Drops every space, and the invisible marks a phone adds when text is copied from a message. */
export const cleanAccountValue = (value: unknown): string =>
  String(value ?? '').replace(/[\s\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '');

/** The account the student gave, or null when they apply for the first time. */
export function ownCuitAccount(data: Record<string, unknown> | null | undefined): CuitAccount | null {
  const cuitEmail = cleanAccountValue(data?.cuit_account_email).toLowerCase();
  const cuitAccessCode = cleanAccountValue(data?.cuit_account_code);
  return cuitEmail && cuitAccessCode ? { cuitEmail, cuitMailPassword: '', cuitAccessCode } : null;
}

export interface OwnAccountProblems {
  email?: string;
  code?: string;
}

/** What the student still has to fix in each box; empty when the account can be sent. */
export function ownAccountProblems(email: unknown, code: unknown): OwnAccountProblems {
  const problems: OwnAccountProblems = {};
  if (!/^[^@]+@[^@]+\.[^@.]+$/.test(cleanAccountValue(email))) problems.email = 'اكتب الإيميل صح، زي name@gmail.com';
  if (!cleanAccountValue(code)) problems.code = 'اكتب الباسورد (كود الدخول)';
  return problems;
}
