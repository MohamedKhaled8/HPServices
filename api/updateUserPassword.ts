import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getAuth } from 'firebase-admin/auth';
import { verifyExamUser } from './_examsAuth.js';
import { isAdminByClaimsOrAllowlist } from './_examsTypes.js';
import { isStudentsOwnSecret } from './_passwordRules.js';
import { siteReader } from './_siteDatabase.js';
import { applySecurityHeaders, initTelemetryFirebaseAdmin } from './telemetry/_shared.js';

const isAdmin = async (uid: string, claims: Record<string, unknown> = {}): Promise<boolean> => {
  if (isAdminByClaimsOrAllowlist(uid, claims)) return true;
  const entry = await (await siteReader()).collection('admins').doc(uid).get();
  return entry.exists && entry.data()?.role !== 'telemetry_admin';
};

/**
 * Two callers: an admin changing a student's password from the dashboard, and the sign-in page bringing a
 * student's sign-in in line with the password on their own entry (nobody is signed in yet at that point).
 */
async function mayChange(req: VercelRequest, uid: string, newPassword: string): Promise<boolean> {
  if (req.headers.authorization) {
    const caller = await verifyExamUser(req);
    if (caller.isAdmin || (await isAdmin(caller.uid))) return true;
  }
  if (await isAdmin(uid)) return false;
  const student = await (await siteReader()).collection('students').doc(uid).get();
  return isStudentsOwnSecret(student.data(), newPassword);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applySecurityHeaders(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { uid, newPassword } = (req.body || {}) as Record<string, unknown>;
  if (typeof uid !== 'string' || typeof newPassword !== 'string' || !uid || !newPassword || uid.includes('/')) {
    return res.status(400).json({ error: 'Missing uid or newPassword' });
  }

  try {
    initTelemetryFirebaseAdmin();
    if (!(await mayChange(req, uid, newPassword))) return res.status(403).json({ error: 'غير مسموح بتغيير كلمة المرور.' });
    const user = await getAuth().updateUser(uid, { password: newPassword });
    return res.status(200).json({ success: true, message: 'Password updated successfully', uid: user.uid });
  } catch (error) {
    const { message, code } = error as { message?: string; code?: string };
    console.error('[updateUserPassword]', error);
    if (message?.startsWith('UNAUTHORIZED')) return res.status(401).json({ error: 'سجّل الدخول من جديد وجرّب مرة أخرى.' });
    return res.status(400).json({ error: message || 'Unknown error', code: code || 'unknown' });
  }
}
