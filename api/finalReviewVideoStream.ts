import crypto from 'crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getHmacSecret } from './telemetry/_shared.js';
import { googleVideo, isGoogleReady, videoPermission } from './_googleVideo.js';
import { countVideoBytes, encryptForRelay, maySiteSendVideo, relayUrlFor } from './_videoTraffic.js';
import type { FinalReviewStreamTokenPayload } from './finalReviewVideoAccess.js';

const FINAL_REVIEW_SERVICE_ID = '8';
const MAX_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB per 206 response (safe for Vercel Serverless)

let cachedDriveToken: { token: string; expiresAt: number } | null = null;
const fileMetaCache = new Map<string, { size: number; mimeType: string; expiresAt: number }>();

function verifyStreamToken(token: string): FinalReviewStreamTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', getHmacSecret())
    .update(`frv:${body}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as FinalReviewStreamTokenPayload;
    if (
      !decoded?.exp ||
      Date.now() > decoded.exp ||
      decoded.serviceId !== FINAL_REVIEW_SERVICE_ID ||
      !decoded.driveFileId
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

async function getServerDriveAccessToken(): Promise<string> {
  if (cachedDriveToken && Date.now() < cachedDriveToken.expiresAt - 60_000) {
    return cachedDriveToken.token;
  }

  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID || process.env.VITE_GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret =
    process.env.GOOGLE_DRIVE_CLIENT_SECRET || process.env.VITE_GOOGLE_DRIVE_CLIENT_SECRET;
  const refreshToken =
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN || process.env.VITE_GOOGLE_DRIVE_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Google Drive server credentials missing');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!tokenRes.ok) {
    throw new Error(`Drive token refresh failed (${tokenRes.status})`);
  }

  const data = (await tokenRes.json()) as { access_token: string; expires_in?: number };
  cachedDriveToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  };
  return data.access_token;
}

async function getDriveFileMeta(
  driveFileId: string,
  accessToken: string
): Promise<{ size: number; mimeType: string }> {
  const cached = fileMetaCache.get(driveFileId);
  if (cached && Date.now() < cached.expiresAt) {
    return { size: cached.size, mimeType: cached.mimeType };
  }

  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?fields=size,mimeType`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!metaRes.ok) {
    throw new Error(`Drive metadata fetch failed (${metaRes.status})`);
  }

  const meta = (await metaRes.json()) as { size?: string; mimeType?: string };
  const size = Number(meta.size || 0);
  const mimeType = meta.mimeType || 'video/mp4';

  if (size > 0) {
    fileMetaCache.set(driveFileId, { size, mimeType, expiresAt: Date.now() + 5 * 60 * 1000 });
  }
  return { size, mimeType };
}

const sendable = new Map<string, { ok: boolean; until: number }>();

/**
 * Whether Google Drive lets the site send this file. The owner of a file on another account can turn
 * downloading off, and then every play fails with 403. Any doubt counts as no.
 */
export async function canSiteSendFile(driveFileId: string): Promise<boolean> {
  const known = sendable.get(driveFileId);
  if (known && Date.now() < known.until) return known.ok;
  try {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?fields=capabilities/canDownload`,
      { headers: { Authorization: `Bearer ${await getServerDriveAccessToken()}` }, signal: AbortSignal.timeout(4000) }
    );
    if (!res.ok) return false;
    const { capabilities } = (await res.json()) as { capabilities?: { canDownload?: boolean } };
    const ok = capabilities?.canDownload === true;
    sendable.set(driveFileId, { ok, until: Date.now() + 5 * 60 * 1000 });
    return ok;
  } catch (err) {
    console.warn('[finalReviewVideoStream] file not checked:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

/** Lets the site's own Google account read this video. */
export const shareWithSite = (driveFileId: string) => googleVideo(driveFileId, getServerDriveAccessToken);

export const canBrowserAskGoogle = (driveFileId: string): Promise<boolean> =>
  isGoogleReady(driveFileId, getServerDriveAccessToken);

/** For an approved subscriber's browser: where the video is on Google, and a permission that ends within the hour. */
async function sendGoogleSource(payload: FinalReviewStreamTokenPayload, res: VercelResponse) {
  if (payload.google !== true) return res.status(403).json({ error: 'Not for this ticket' });
  try {
    const [{ size, mimeType }, { token, until }] = await Promise.all([
      googleVideo(payload.driveFileId, getServerDriveAccessToken),
      videoPermission(),
    ]);
    return res
      .status(200)
      .json({ fileId: payload.driveFileId, permission: token, size, mimeType, usableUntil: Math.min(payload.exp, until) });
  } catch (err) {
    console.error('[finalReviewVideoStream] google:', err instanceof Error ? err.message : String(err));
    return res.status(502).json({ error: 'Stream error' });
  }
}

/** For the second server only: where this ticket's file is, encrypted so nobody else can read it. */
async function sendSourceToRelay(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const payload = verifyStreamToken(typeof req.body?.token === 'string' ? req.body.token : '');
  if (!payload) return res.status(401).json({ error: 'Invalid or expired stream token' });
  if (req.body?.google === true) return sendGoogleSource(payload, res);
  try {
    const driveToken = await getServerDriveAccessToken();
    const { size, mimeType } = await getDriveFileMeta(payload.driveFileId, driveToken);
    if (!(size > 0)) throw new Error('the file has no size');
    const usableUntil = Math.min(payload.exp, (cachedDriveToken?.expiresAt ?? 0) - 60_000);
    return res
      .status(200)
      .json(await encryptForRelay({ driveFileId: payload.driveFileId, driveToken, size, mimeType, usableUntil }));
  } catch (err) {
    console.error('[finalReviewVideoStream] second server:', err instanceof Error ? err.message : String(err));
    return res.status(502).json({ error: 'Stream error' });
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method === 'POST') return sendSourceToRelay(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const tokenParam = typeof req.query.token === 'string' ? req.query.token : '';
  const payload = verifyStreamToken(tokenParam);
  if (!payload) {
    return res.status(401).json({ error: 'Invalid or expired stream token' });
  }

  const relayUrl = await relayUrlFor(tokenParam);
  if (relayUrl) {
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(307, relayUrl);
  }
  if (!(await maySiteSendVideo())) {
    res.setHeader('Retry-After', '20');
    return res.status(503).json({ error: 'Stream error' });
  }

  try {
    const driveToken = await getServerDriveAccessToken();
    const { size, mimeType } = await getDriveFileMeta(payload.driveFileId, driveToken);

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mimeType);

    if (req.method === 'HEAD') {
      if (size > 0) res.setHeader('Content-Length', String(size));
      return res.status(200).end();
    }

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
    let start = 0;
    let end = size > 0 ? Math.min(size - 1, MAX_CHUNK_BYTES - 1) : MAX_CHUNK_BYTES - 1;

    if (rangeHeader) {
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/i);
      if (match) {
        start = Number(match[1]);
        const requestedEnd = match[2] ? Number(match[2]) : start + MAX_CHUNK_BYTES - 1;
        end = Math.min(
          requestedEnd,
          start + MAX_CHUNK_BYTES - 1,
          size > 0 ? size - 1 : requestedEnd
        );
      }
    }

    if (size > 0 && start >= size) {
      res.setHeader('Content-Range', `bytes */${size}`);
      return res.status(416).end();
    }

    const driveRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(payload.driveFileId)}?alt=media`,
      {
        headers: {
          Authorization: `Bearer ${driveToken}`,
          Range: `bytes=${start}-${end}`,
        },
      }
    );

    if (!driveRes.ok && driveRes.status !== 206) {
      return res.status(driveRes.status).end();
    }

    const [body] = await Promise.all([driveRes.arrayBuffer(), countVideoBytes(end - start + 1)]);
    const buffer = Buffer.from(body);
    const actualEnd = start + buffer.length - 1;

    res.setHeader('Content-Length', String(buffer.length));
    if (size > 0) {
      res.setHeader('Content-Range', `bytes ${start}-${actualEnd}/${size}`);
    } else {
      const driveContentRange = driveRes.headers.get('content-range');
      if (driveContentRange) res.setHeader('Content-Range', driveContentRange);
    }

    return res.status(206).send(buffer);
  } catch (error: unknown) {
    const errObj = error instanceof Error ? error : null;
    const errMsg = errObj?.message || String(error);
    console.error('[finalReviewVideoStream] Error:', errMsg, '\n', errObj?.stack || '');
    const isLocalOrDev = !process.env.VERCEL || process.env.NODE_ENV !== 'production';
    return res.status(500).json({
      error: 'Stream error',
      ...(isLocalOrDev ? { detail: errMsg } : {}),
    });
  }
}
