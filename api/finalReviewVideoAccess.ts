import crypto from 'crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { verifyExamUser, type VerifiedExamUser } from './_examsAuth.js';
import { copyReader, siteCopy, siteReader, type SiteReader } from './_siteDatabase.js';
import { changeVideoLibrary, readVideoLibrary } from './_videoLibrary.js';
import { videoStreamUrl } from './_videoTraffic.js';
import { adminView, isLibraryChange, studentView } from './_videoLibraryTypes.js';
import {
  applySecurityHeaders,
  getHmacSecret,
  getTelemetryDb,
  sanitizeText,
} from './telemetry/_shared.js';

const FINAL_REVIEW_SERVICE_ID = '8';
// Long enough for a whole lecture: every 2 MB chunk is checked against it, so a short
// ticket cut videos off mid-watch. The player also asks for a new one if a chunk fails.
const STREAM_TOKEN_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours
const ENTITLEMENT_CACHE_TTL_MS = 60 * 1000; // 60 seconds
// An approved student is checked against the main database once a day; in between the saved approval is enough.
const SAVED_APPROVAL_MS = 24 * 60 * 60 * 1000;
// With its daily limit used up the main database may stay silent instead of refusing.
const MAIN_DATABASE_WAIT_MS = 6000;
const SAVED_APPROVAL_WAIT_MS = 3000;
const RTDB_CACHE_PREFIX = 'finalReview_cache';
// Bump to fill the entitlement backup again from every approved Final Review request.
const ENTITLEMENTS_BACKFILL_VERSION = 1;
const RTDB_KEY_RE = /^[^.#$[\]/]{1,128}$/;

/** Static public Final Review videos (`videoId -> driveFileId`) that bypass Firestore completely. */
const STATIC_PUBLIC_DRIVE_SOURCES: Record<string, string> = {
  static_edtech_ch1_review: '1p2xw5Q6utWNO2MP0rmFmGmJPWTnM3kQt',
};

async function readRtdbEntitlement(
  uid: string
): Promise<{ isAdmin: boolean; isApprovedSubscriber: boolean; isRecent: boolean } | null> {
  try {
    const snap = await withTimeLimit(
      getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/entitlements/${uid}`).get(),
      SAVED_APPROVAL_WAIT_MS
    );
    const val = snap.val() as {
      isAdmin?: boolean;
      isApprovedSubscriber?: boolean;
      updatedAt?: number;
    } | null;
    // Kept current on every Firestore check and on every admin approval, so it does not expire.
    if (!val) return null;
    return {
      isAdmin: Boolean(val.isAdmin),
      isApprovedSubscriber: Boolean(val.isApprovedSubscriber),
      isRecent: Date.now() - Number(val.updatedAt || 0) < SAVED_APPROVAL_MS,
    };
  } catch {
    return null;
  }
}

async function writeRtdbEntitlement(
  uid: string,
  isAdmin: boolean,
  isApprovedSubscriber: boolean
): Promise<void> {
  if (!RTDB_KEY_RE.test(uid)) return;
  try {
    const entRef = getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/entitlements/${uid}`);
    // Mirror revocations too, so the backup never unlocks someone Firestore no longer allows.
    if (!isAdmin && !isApprovedSubscriber) {
      await entRef.remove();
      return;
    }
    await entRef.set({ isAdmin, isApprovedSubscriber, updatedAt: Date.now() });
  } catch {
    // non-fatal cache write
  }
}

const entitlementCache = new Map<
  string,
  { isAdmin: boolean; isApprovedSubscriber: boolean; expiresAt: number }
>();

function isFirestoreQuotaError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  const msg = err instanceof Error ? err.message : String(err || '');
  return code === 8 || /RESOURCE_EXHAUSTED|Quota exceeded/i.test(msg);
}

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

function isApprovedStatusValue(status: unknown): boolean {
  const normalized = String(status || '').trim().toLowerCase();
  return normalized === 'completed' || normalized === 'approved';
}

interface Entitlement {
  isAdmin: boolean;
  isApprovedSubscriber: boolean;
}

/** Whether the student may watch subscriber videos. Asks the main database only without a recent saved approval. */
async function readEntitlement(uid: string): Promise<Entitlement> {
  const now = Date.now();
  const cached = entitlementCache.get(uid);
  if (cached && cached.expiresAt > now) return cached;

  const saved = await readRtdbEntitlement(uid);
  const isEnough = saved?.isRecent && (saved.isAdmin || saved.isApprovedSubscriber);
  const current = isEnough ? saved : await checkEntitlement(uid, saved);
  entitlementCache.set(uid, { ...current, expiresAt: now + ENTITLEMENT_CACHE_TTL_MS });
  return current;
}

/** Asks the main database. With its daily limit used up: the saved answer, or the site's copy. */
async function checkEntitlement(uid: string, saved: Entitlement | null): Promise<Entitlement> {
  try {
    const current = await withTimeLimit(
      siteReader().then((db) => readMainEntitlement(db, uid)),
      MAIN_DATABASE_WAIT_MS
    );
    await writeRtdbEntitlement(uid, current.isAdmin, current.isApprovedSubscriber);
    return current;
  } catch (err) {
    if (!isFirestoreQuotaError(err)) throw err;
    return saved ?? readMainEntitlement(copyReader(siteCopy()), uid);
  }
}

async function withTimeLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('RESOURCE_EXHAUSTED: no answer in time')), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

async function readMainEntitlement(db: SiteReader, uid: string): Promise<Entitlement> {
  if ((await db.collection('admins').doc(uid).get()).exists) return { isAdmin: true, isApprovedSubscriber: false };

  const candidateStudentIds = [uid];
  const legacyId = (await db.collection('students').doc(uid).get()).data()?.legacyId;
  if (typeof legacyId === 'string' && legacyId && legacyId !== uid) candidateStudentIds.push(legacyId);

  const reqSnap = await db
    .collection(`serviceRequests_${FINAL_REVIEW_SERVICE_ID}`)
    .where('studentId', 'in', candidateStudentIds)
    .get();
  return { isAdmin: false, isApprovedSubscriber: reqSnap.docs.some((d) => isApprovedStatusValue(d.data()?.status)) };
}

/** The signed-in user, or null when nobody is signed in or the session is over. */
async function signedInUser(req: VercelRequest): Promise<VerifiedExamUser | null> {
  try {
    return await verifyExamUser(req);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('UNAUTHORIZED')) return null;
    throw err;
  }
}

const isVideoAdmin = async (user: VerifiedExamUser): Promise<boolean> =>
  user.isAdmin || (await readEntitlement(user.uid)).isAdmin;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applySecurityHeaders(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ authorized: false, error: 'Method not allowed' });
  }

  try {
    const body = (req.body || {}) as {
      videoId?: string;
      serviceId?: string;
      action?: string;
      studentIds?: unknown;
      force?: boolean;
      direct?: boolean;
    };
    const action = sanitizeText(body.action, 32);
    if (action === 'catalog') return res.status(200).json(studentView(await readVideoLibrary()));
    if (action === 'status') return await handleStatusAction(req, res);
    if (action === 'syncEntitlements') return await handleSyncEntitlementsAction(req, body, res);
    if (action === 'library' || isLibraryChange(action)) return await handleLibraryAction(action, req, res);

    const videoId = sanitizeText(body.videoId, 128);
    const serviceId = sanitizeText(body.serviceId, 32);

    if (!videoId || serviceId !== FINAL_REVIEW_SERVICE_ID) {
      return res.status(400).json({
        authorized: false,
        reason: 'طلب غير صالح أو خارج نطاق خدمة المراجعة النهائية.',
      });
    }

    const staticDriveFileId = STATIC_PUBLIC_DRIVE_SOURCES[videoId];
    if (staticDriveFileId) {
      const exp = Date.now() + STREAM_TOKEN_TTL_MS;
      const streamToken = signFinalReviewStreamToken({
        uid: 'public',
        videoId,
        serviceId: FINAL_REVIEW_SERVICE_ID,
        driveFileId: staticDriveFileId,
        exp,
      });
      return res.status(200).json({
        authorized: true,
        streamUrl: `/api/finalReviewVideoStream?token=${encodeURIComponent(streamToken)}`,
        expiresAt: exp,
        watermarkText: 'public',
      });
    }

    const [library, user] = await Promise.all([readVideoLibrary(), signedInUser(req)]);
    const isPublicVideo = library.items.some((item) => item.id === videoId && item.isPublic === true);
    if (!user && !isPublicVideo) {
      return res.status(401).json({
        authorized: false,
        reason: req.headers.authorization
          ? 'انتهت جلسة تسجيل الدخول. يرجى إعادة تسجيل الدخول.'
          : 'يرجى تسجيل الدخول أولاً.',
      });
    }

    if (user && !user.isAdmin && !isPublicVideo) {
      const { isAdmin, isApprovedSubscriber } = await readEntitlement(user.uid);
      if (!isAdmin && !isApprovedSubscriber) {
        return res.status(403).json({
          authorized: false,
          reason: 'للمشتركين فقط — اشترك في خدمة المراجعة النهائية وانتظر الموافقة لفتح الفيديو',
        });
      }
    }

    const driveFileId = library.sources[videoId]?.driveFileId;
    if (!driveFileId) {
      return res.status(404).json({
        authorized: false,
        reason: 'تعذر العثور على مصدر الفيديو.',
      });
    }

    const uid = user?.uid || 'public';
    const exp = Date.now() + STREAM_TOKEN_TTL_MS;
    const streamToken = signFinalReviewStreamToken({
      uid,
      videoId,
      serviceId: FINAL_REVIEW_SERVICE_ID,
      driveFileId,
      exp,
    });

    const watermarkLabel = sanitizeText(user?.email || uid.slice(0, 8), 80);

    return res.status(200).json({
      authorized: true,
      streamUrl: await videoStreamUrl(streamToken, body.direct === true),
      expiresAt: exp,
      watermarkText: watermarkLabel,
    });
  } catch (error: unknown) {
    const errObj = error instanceof Error ? error : null;
    const errMsg = errObj?.message || String(error);
    console.error('[finalReviewVideoAccess] Unhandled error:', errMsg, '\n', errObj?.stack || '');
    const isLocalOrDev = !process.env.VERCEL || process.env.NODE_ENV !== 'production';
    if (isFirestoreQuotaError(error)) {
      return res.status(503).json({
        authorized: false,
        reason: 'تعذر التأكد من اشتراكك الآن. يرجى المحاولة بعد قليل.',
        ...(isLocalOrDev ? { detail: errMsg } : {}),
      });
    }
    return res.status(500).json({
      authorized: false,
      reason: 'تعذر التحقق من صلاحية تشغيل الفيديو.',
      ...(isLocalOrDev ? { detail: errMsg } : {}),
    });
  }
}

/** The dashboard's video list and every change to it. Admins only; the answer is the list after the change. */
async function handleLibraryAction(action: string, req: VercelRequest, res: VercelResponse) {
  try {
    if (!(await isVideoAdmin(await verifyExamUser(req)))) throw new Error('FORBIDDEN: admins only');
    if (action === 'library') return res.status(200).json(adminView(await readVideoLibrary()));
    const { before, after } = await changeVideoLibrary(action, (req.body || {}) as Record<string, unknown>);
    const removed = action === 'deleteVideo' ? before.sources[String(req.body?.videoId || '').trim()] : undefined;
    return res.status(200).json({ ...adminView(after), ...(removed ? { driveFileId: removed.driveFileId } : {}) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const known = message.match(/^(BAD_REQUEST|UNAUTHORIZED|FORBIDDEN): (.*)$/s);
    console.error(`[finalReviewVideoAccess] ${action} failed:`, message);
    if (known?.[1] === 'BAD_REQUEST') return res.status(400).json({ error: known[2] });
    if (known) return res.status(known[1] === 'FORBIDDEN' ? 403 : 401).json({ error: 'سجّل الدخول بحساب الأدمن وجرّب تاني.' });
    return res.status(503).json({ error: 'السيرفر مردش دلوقتي، جرّب تاني بعد لحظات.' });
  }
}

/**
 * Whether the signed-in student is an approved subscriber, read from the backup only so it
 * costs no Firestore reads. It only unlocks the page; every play is still checked in full.
 */
async function handleStatusAction(req: VercelRequest, res: VercelResponse) {
  try {
    const user = await signedInUser(req);
    if (!user) return res.status(401).json({ isApprovedSubscriber: false });
    const ent = await readRtdbEntitlement(user.uid);
    return res.status(200).json({ isApprovedSubscriber: Boolean(ent?.isAdmin || ent?.isApprovedSubscriber) });
  } catch {
    return res.status(200).json({ isApprovedSubscriber: false });
  }
}

/**
 * Admin only. With `studentIds`: re-reads those students' Final Review requests and updates the
 * backup (after an approval, a status change or a delete). Without: fills the backup once from
 * every approved request, then skips until ENTITLEMENTS_BACKFILL_VERSION is bumped.
 */
async function handleSyncEntitlementsAction(
  req: VercelRequest,
  body: { studentIds?: unknown; force?: boolean },
  res: VercelResponse
) {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!(await isVideoAdmin(user))) return res.status(403).json({ error: 'Forbidden' });
  const db = await siteReader();

  const requests = db.collection(`serviceRequests_${FINAL_REVIEW_SERVICE_ID}`);
  const studentIds = Array.isArray(body.studentIds)
    ? Array.from(
        new Set(body.studentIds.map((id) => sanitizeText(id, 128)).filter((id) => RTDB_KEY_RE.test(id)))
      ).slice(0, 50)
    : [];

  if (studentIds.length > 0) {
    for (let i = 0; i < studentIds.length; i += 10) {
      const chunk = studentIds.slice(i, i + 10);
      const snap = await requests.where('studentId', 'in', chunk).get();
      const approved = new Set(
        snap.docs
          .filter((d) => isApprovedStatusValue(d.data()?.status))
          .map((d) => String(d.data()?.studentId || ''))
      );
      await Promise.all(chunk.map((id) => writeRtdbEntitlement(id, false, approved.has(id))));
    }
    return res.status(200).json({ synced: studentIds.length });
  }

  const metaRef = getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/meta/entitlementsBackfillVersion`);
  if (!body.force && (await metaRef.get()).val() === ENTITLEMENTS_BACKFILL_VERSION) {
    return res.status(200).json({ skipped: true });
  }
  const snap = await requests.where('status', 'in', ['completed', 'approved']).get();
  const now = Date.now();
  const updates: Record<string, { isAdmin: boolean; isApprovedSubscriber: boolean; updatedAt: number }> = {};
  for (const d of snap.docs) {
    const id = String(d.data()?.studentId || '');
    if (RTDB_KEY_RE.test(id)) updates[id] = { isAdmin: false, isApprovedSubscriber: true, updatedAt: now };
  }
  if (Object.keys(updates).length > 0) {
    await getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/entitlements`).update(updates);
  }
  await metaRef.set(ENTITLEMENTS_BACKFILL_VERSION);
  return res.status(200).json({ backfilled: Object.keys(updates).length });
}
