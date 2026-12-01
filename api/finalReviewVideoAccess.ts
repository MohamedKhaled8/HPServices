import crypto from 'crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import {
  applySecurityHeaders,
  getHmacSecret,
  initTelemetryFirebaseAdmin,
  sanitizeText,
} from './telemetry/_shared.js';

const FINAL_REVIEW_SERVICE_ID = '8';
const FINAL_REVIEW_SOURCES_COLLECTION = 'finalReviewVideoSources';
const STREAM_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface FinalReviewStreamTokenPayload {
  uid: string;
  videoId: string;
  serviceId: string;
  driveFileId: string;
  exp: number;
}

export function signFinalReviewStreamToken(payload: FinalReviewStreamTokenPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getHmacSecret())
    .update(`frv:${body}`)
    .digest('base64url');
  return `${body}.${sig}`;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applySecurityHeaders(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ authorized: false, error: 'Method not allowed' });
  }

  try {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return res.status(401).json({
        authorized: false,
        reason: 'يرجى تسجيل الدخول أولاً.',
      });
    }

    const body = (req.body || {}) as { videoId?: string; serviceId?: string };
    const videoId = sanitizeText(body.videoId, 128);
    const serviceId = sanitizeText(body.serviceId, 32);

    if (!videoId || serviceId !== FINAL_REVIEW_SERVICE_ID) {
      return res.status(400).json({
        authorized: false,
        reason: 'طلب غير صالح أو خارج نطاق خدمة المراجعة النهائية.',
      });
    }

    initTelemetryFirebaseAdmin();
    const decoded = await getAuth().verifyIdToken(idToken);
    const uid = decoded.uid;
    const db = getFirestore();

    // 1. Check Admin OR approved Final Review subscription (`serviceRequests_8`)
    const adminSnap = await db.collection('admins').doc(uid).get();
    const isAdmin = adminSnap.exists;

    let isApprovedSubscriber = false;
    if (!isAdmin) {
      const reqSnap = await db
        .collection(`serviceRequests_${FINAL_REVIEW_SERVICE_ID}`)
        .where('studentId', '==', uid)
        .get();

      isApprovedSubscriber = reqSnap.docs.some((docSnap) => {
        const status = String(docSnap.data()?.status || '').trim().toLowerCase();
        return status === 'completed' || status === 'approved';
      });
    }

    if (!isAdmin && !isApprovedSubscriber) {
      return res.status(403).json({
        authorized: false,
        reason: 'للمشتركين فقط — اشترك في خدمة المراجعة النهائية وانتظر الموافقة لفتح الفيديو',
      });
    }

    // 2. Resolve protected Drive file ID from admin-only collection
    const sourceSnap = await db.collection(FINAL_REVIEW_SOURCES_COLLECTION).doc(videoId).get();
    if (!sourceSnap.exists) {
      return res.status(404).json({
        authorized: false,
        reason: 'الفيديو غير موجود.',
      });
    }

    const sourceData = sourceSnap.data() as {
      serviceId?: string;
      driveFileId?: string;
    };

    if (String(sourceData?.serviceId || '') !== FINAL_REVIEW_SERVICE_ID || !sourceData?.driveFileId) {
      return res.status(403).json({
        authorized: false,
        reason: 'مصدر الفيديو غير صالح لخدمة المراجعة النهائية.',
      });
    }

    const exp = Date.now() + STREAM_TOKEN_TTL_MS;
    const streamToken = signFinalReviewStreamToken({
      uid,
      videoId,
      serviceId: FINAL_REVIEW_SERVICE_ID,
      driveFileId: sourceData.driveFileId,
      exp,
    });

    const watermarkLabel = sanitizeText(decoded.email || uid.slice(0, 8), 80);

    return res.status(200).json({
      authorized: true,
      streamUrl: `/api/finalReviewVideoStream?token=${encodeURIComponent(streamToken)}`,
      expiresAt: exp,
      watermarkText: watermarkLabel,
    });
  } catch (error: unknown) {
    console.error('finalReviewVideoAccess error:', error);
    return res.status(500).json({
      authorized: false,
      reason: 'تعذر التحقق من صلاحية تشغيل الفيديو.',
    });
  }
}
