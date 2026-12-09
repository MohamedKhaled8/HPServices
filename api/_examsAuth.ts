import type { VercelRequest } from '@vercel/node';
import { getAuth } from 'firebase-admin/auth';
import { isAdminByClaimsOrAllowlist } from './_examsTypes.js';
import { initTelemetryFirebaseAdmin } from './telemetry/_shared.js';

export interface VerifiedExamUser {
  uid: string;
  email: string;
  isAdmin: boolean;
}

function getFirebaseWebApiKey(): string {
  return process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || '';
}

async function verifyViaRest(idToken: string): Promise<VerifiedExamUser | null> {
  const apiKey = getFirebaseWebApiKey();
  if (!apiKey) return null;

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  );
  if (!res.ok) return null;

  const data = (await res.json()) as {
    users?: Array<{ localId?: string; email?: string; customAttributes?: string }>;
  };
  const user = data?.users?.[0];
  if (!user?.localId) return null;

  let claims: Record<string, unknown> = {};
  if (user.customAttributes) {
    try {
      claims = JSON.parse(user.customAttributes) as Record<string, unknown>;
    } catch {
      claims = {};
    }
  }
  return {
    uid: user.localId,
    email: user.email || '',
    isAdmin: isAdminByClaimsOrAllowlist(user.localId, claims),
  };
}

export async function verifyExamUser(req: VercelRequest): Promise<VerifiedExamUser> {
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) {
    throw new Error('UNAUTHORIZED: Missing Bearer token');
  }
  const token = match[1].trim();

  try {
    initTelemetryFirebaseAdmin();
    const decoded = await getAuth().verifyIdToken(token, true);
    const claims = decoded as Record<string, unknown>;
    return {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : '',
      isAdmin: isAdminByClaimsOrAllowlist(decoded.uid, claims),
    };
  } catch (adminErr) {
    const restUser = await verifyViaRest(token);
    if (restUser) return restUser;
    const msg = adminErr instanceof Error ? adminErr.message : 'Invalid token';
    throw new Error(`UNAUTHORIZED: ${msg}`);
  }
}

export function requireAdmin(user: VerifiedExamUser): void {
  if (!user.isAdmin) {
    throw new Error('FORBIDDEN: Admin permissions required');
  }
}
