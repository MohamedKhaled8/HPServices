/**
 * Lets an approved subscriber's browser take a video straight from Google Drive, so the bytes cost the
 * site nothing. The file stays private: it is shared only with the site's own Google account, and the
 * browser gets that account's read-only permission, which ends within the hour and opens nothing but
 * the videos shared this way.
 */
import crypto from 'crypto';
import { parseServiceAccountJson } from './telemetry/_shared.js';

const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const FRESH_MS = 10 * 60_000;
const WAIT_MS = 5000;

export interface GoogleVideo {
  size: number;
  mimeType: string;
}

function siteAccount(): { email: string; key: string } {
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json?.trim().startsWith('{')) {
    try {
      const a = parseServiceAccountJson(json);
      return { email: a.client_email ?? a.clientEmail, key: (a.private_key ?? a.privateKey).replace(/\\n/g, '\n') };
    } catch {
      // the separate settings below
    }
  }
  const email = process.env.FIREBASE_CLIENT_EMAIL;
  const key = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!email || !key) throw new Error('the site account is not set up');
  return { email, key };
}

let permission: { token: string; until: number } | null = null;

/** Read-only, and only for files shared with the site's account. Never ask for a wider scope: browsers receive this. */
export async function videoPermission(): Promise<{ token: string; until: number }> {
  if (permission && permission.until - Date.now() > 15 * 60_000) return permission;
  const { email, key } = siteAccount();
  const now = Math.floor(Date.now() / 1000);
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    iss: email,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now - 30,
    exp: now + 3500,
  })}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (!res.ok) throw new Error(`site account permission ${res.status}`);
  const data = (await res.json()) as { access_token: string; expires_in?: number };
  permission = { token: data.access_token, until: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000 };
  return permission;
}

async function lookAt(fileId: string): Promise<GoogleVideo | null> {
  const res = await fetch(`${DRIVE}/${encodeURIComponent(fileId)}?fields=size,mimeType,capabilities/canDownload`, {
    headers: { Authorization: `Bearer ${(await videoPermission()).token}` },
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`video check ${res.status}`);
  const file = (await res.json()) as { size?: string; mimeType?: string; capabilities?: { canDownload?: boolean } };
  const size = Number(file.size || 0);
  if (!(size > 0) || file.capabilities?.canDownload !== true) throw new Error('Google does not send this file');
  return { size, mimeType: file.mimeType || 'video/mp4' };
}

const known = new Map<string, { video: Promise<GoogleVideo>; until: number }>();

async function shareAndLook(fileId: string, ownerToken: () => Promise<string>): Promise<GoogleVideo> {
  const seen = await lookAt(fileId);
  if (seen) return seen;
  const res = await fetch(`${DRIVE}/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await ownerToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'user', role: 'reader', emailAddress: siteAccount().email }),
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (!res.ok) throw new Error(`video sharing ${res.status}`);
  const shared = await lookAt(fileId);
  if (!shared) throw new Error('the shared video is not visible yet');
  return shared;
}

/** The video as Google will send it. A new video is shared with the site's account the first time it is opened. */
export function googleVideo(fileId: string, ownerToken: () => Promise<string>): Promise<GoogleVideo> {
  const saved = known.get(fileId);
  if (saved && Date.now() < saved.until) return saved.video;
  const video = shareAndLook(fileId, ownerToken);
  known.set(fileId, { video, until: Date.now() + FRESH_MS });
  video.catch(() => known.delete(fileId));
  return video;
}

/** Whether browsers may take this video from Google now. Any trouble or delay means the older way. */
export async function isGoogleReady(fileId: string, ownerToken: () => Promise<string>): Promise<boolean> {
  if (process.env.VIDEO_FROM_GOOGLE === 'off') return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), 4000);
  });
  const ready = googleVideo(fileId, ownerToken).then(
    () => true,
    (err) => {
      console.warn('[googleVideo]', err instanceof Error ? err.message : String(err));
      return false;
    }
  );
  return Promise.race([ready, late]).finally(() => clearTimeout(timer));
}
