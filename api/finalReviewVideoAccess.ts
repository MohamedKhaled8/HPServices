import crypto from 'crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { verifyExamUser, type VerifiedExamUser } from './_examsAuth.js';
import { copyReader, siteCopy, siteMode, siteReader, type SiteReader } from './_siteDatabase.js';
import { isEnough, planRepair, type Entitlement, type SavedEntitlement } from './_videoApproval.js';
import { changeVideoLibrary, readVideoLibrary } from './_videoLibrary.js';
import { bunnyStream, createBunnyUpload, deleteBunnyCopy, isBunnyFor, syncBunny, withBunnyDetails } from './_bunny.js';
import { videoStreamUrl } from './_videoTraffic.js';
import { canBrowserAskGoogle, canSiteSendFile, shareWithSite } from './finalReviewVideoStream.js';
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
// With its daily limit used up the main database may stay silent instead of refusing.
const MAIN_DATABASE_WAIT_MS = 6000;
const SAVED_APPROVAL_WAIT_MS = 3000;
const RTDB_CACHE_PREFIX = 'finalReview_cache';
const REPAIR_EVERY_MS = 60 * 60 * 1000;
const REPAIR_MAX_CHECKS = 5;
const RTDB_KEY_RE = /^[^.#$[\]/]{1,128}$/;

/** Static public Final Review videos (`videoId -> driveFileId`) that bypass Firestore completely. */
const STATIC_PUBLIC_DRIVE_SOURCES: Record<string, string> = {
  static_edtech_ch1_review: '1p2xw5Q6utWNO2MP0rmFmGmJPWTnM3kQt',
};

async function readSavedEntitlement(uid: string): Promise<SavedEntitlement | null> {
  const snap = await withTimeLimit(
    getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/entitlements/${uid}`).get(),
    SAVED_APPROVAL_WAIT_MS
  );
  const val = snap.val() as Partial<SavedEntitlement> | null;
  if (!val) return null;
  return {
    isAdmin: Boolean(val.isAdmin),
    isApprovedSubscriber: Boolean(val.isApprovedSubscriber),
    updatedAt: Number(val.updatedAt || 0),
  };
}

/** Throws when it was not saved. A "no" is saved too, so an older approval in the site's copy cannot unlock someone again. */
async function saveEntitlement(uid: string, { isAdmin, isApprovedSubscriber }: Entitlement): Promise<void> {
  await getTelemetryDb()
    .ref(`${RTDB_CACHE_PREFIX}/entitlements/${uid}`)
    .set({ isAdmin, isApprovedSubscriber, updatedAt: Date.now() });
  entitlementCache.delete(uid);
}

/** While a student waits for a video: the answer is right even when it could not be saved. */
const rememberEntitlement = (uid: string, answer: Entitlement): Promise<void> =>
  withTimeLimit(saveEntitlement(uid, answer), SAVED_APPROVAL_WAIT_MS).catch((err) =>
    console.warn('[finalReviewVideoAccess] list not written:', err instanceof Error ? err.message : err)
  );

const SUBSCRIBER: Entitlement = { isAdmin: false, isApprovedSubscriber: true };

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
  /** The browser may take subscriber videos straight from Google with this ticket. */
  google?: boolean;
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

/** Whether the student may watch subscriber videos. A student on the list never costs a Firestore read. */
async function readEntitlement(uid: string): Promise<Entitlement> {
  const now = Date.now();
  const cached = entitlementCache.get(uid);
  if (cached && cached.expiresAt > now) return cached;

  const known = await readKnownEntitlement(uid);
  const current = known && isEnough(known, now) ? known : await askMainDatabase(uid, known);
  entitlementCache.set(uid, { ...current, expiresAt: now + ENTITLEMENT_CACHE_TTL_MS });
  return current;
}

/** What is known without a Firestore read: the list, or the site's copy for someone the list does not mention. */
async function readKnownEntitlement(uid: string): Promise<SavedEntitlement | null> {
  try {
    const saved = await readSavedEntitlement(uid);
    if (saved) return saved;
    const copied = await withTimeLimit(readMainEntitlement(copyReader(siteCopy()), uid), SAVED_APPROVAL_WAIT_MS);
    if (!copied.isApprovedSubscriber) return { ...copied, updatedAt: 0 };
    await rememberEntitlement(uid, SUBSCRIBER);
    return { ...copied, updatedAt: Date.now() };
  } catch (err) {
    console.warn('[finalReviewVideoAccess] list not readable:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** The last resort. With its daily limit used up, what is already known counts. */
async function askMainDatabase(uid: string, known: Entitlement | null): Promise<Entitlement> {
  try {
    const current = await withTimeLimit(
      siteReader().then((db) => readMainEntitlement(db, uid)),
      MAIN_DATABASE_WAIT_MS
    );
    await rememberEntitlement(uid, current);
    return current;
  } catch (err) {
    if (!known || !isFirestoreQuotaError(err)) throw err;
    return known;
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
      approved?: boolean;
      direct?: boolean;
    };
    const action = sanitizeText(body.action, 32);
    if (action === 'catalog') {
      const library = await readVideoLibrary();
      syncBunny(library, shareWithSite);
      return res.status(200).json(withBunnyDetails(studentView(library), library));
    }
    if (action === 'status') return await handleStatusAction(req, res);
    if (action === 'syncEntitlements') return await handleSyncEntitlementsAction(req, body, res);
    if (action === 'library' || action === 'bunnyUpload' || isLibraryChange(action)) return await handleLibraryAction(action, req, res);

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
      // The player then opens Google's own viewer at once. Waiting for the video itself to fail is not
      // enough: some phone browsers show their own error and never tell the page.
      if (!(await canSiteSendFile(staticDriveFileId))) {
        return res.status(200).json({ authorized: false, reason: 'تعذر تشغيل الفيديو الآن، جرّب مرة أخرى بعد لحظات.' });
      }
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

    let maySeeAll = user?.isAdmin === true;
    let isAdminViewer = maySeeAll;
    if (user && !user.isAdmin && !isPublicVideo) {
      const { isAdmin, isApprovedSubscriber } = await readEntitlement(user.uid);
      maySeeAll = isAdmin || isApprovedSubscriber;
      isAdminViewer = isAdmin;
      if (!isAdmin && !isApprovedSubscriber) {
        return res.status(403).json({
          authorized: false,
          reason: 'للمشتركين فقط — اشترك في خدمة المراجعة النهائية وانتظر الموافقة لفتح الفيديو',
        });
      }
    }

    const source = library.sources[videoId];
    if (!source) {
      return res.status(404).json({
        authorized: false,
        reason: 'تعذر العثور على مصدر الفيديو.',
      });
    }

    const uid = user?.uid || 'public';
    const exp = Date.now() + STREAM_TOKEN_TTL_MS;
    const watermarkLabel = sanitizeText(user?.email || uid.slice(0, 8), 80);
    const { driveFileId } = source;
    // `direct` is asked for after a break, so the video then comes from somewhere else, if it is anywhere else.
    const mayUseBunny = !driveFileId || (body.direct !== true && isBunnyFor(isAdminViewer));
    const fromBunny = mayUseBunny ? await bunnyStream(source, exp) : null;
    if (fromBunny) {
      return res.status(200).json({ authorized: true, ...fromBunny, expiresAt: exp, watermarkText: watermarkLabel });
    }

    if (!driveFileId) {
      return res.status(503).json({
        authorized: false,
        reason: source.bunnyFile
          ? 'تعذر تشغيل الفيديو الآن، جرّب مرة أخرى بعد لحظات.'
          : 'الفيديو لسه بيتجهز، جرّب بعد دقايق.',
      });
    }

    const ticket = { uid, videoId, serviceId: FINAL_REVIEW_SERVICE_ID, driveFileId, exp };
    const streamToken = signFinalReviewStreamToken(ticket);
    // Google's permission opens every subscriber video, so someone here only for a free video never gets it.
    const [streamUrl, fromGoogle] = await Promise.all([
      videoStreamUrl(streamToken),
      maySeeAll && body.direct !== true ? canBrowserAskGoogle(driveFileId) : false,
    ]);

    return res.status(200).json({
      authorized: true,
      streamUrl,
      ...(fromGoogle ? { googleTicket: signFinalReviewStreamToken({ ...ticket, google: true }) } : {}),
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
    if (action === 'library') {
      const library = await readVideoLibrary();
      syncBunny(library, shareWithSite);
      return res.status(200).json(withBunnyDetails(adminView(library), library));
    }
    if (action === 'bunnyUpload') {
      const { videoId, title } = (req.body || {}) as { videoId?: unknown; title?: unknown };
      return res.status(200).json(await createBunnyUpload(sanitizeText(videoId, 128), sanitizeText(title, 200)));
    }
    const { before, after } = await changeVideoLibrary(action, (req.body || {}) as Record<string, unknown>);
    const removed = action === 'deleteVideo' ? before.sources[String(req.body?.videoId || '').trim()] : undefined;
    if (removed) await deleteBunnyCopy(removed);
    if (action === 'saveVideo') syncBunny(after, shareWithSite, String((req.body?.item as { id?: unknown })?.id ?? ''));
    return res.status(200).json({ ...withBunnyDetails(adminView(after), after), ...(removed?.driveFileId ? { driveFileId: removed.driveFileId } : {}) });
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
 * Whether the signed-in student is an approved subscriber, without a Firestore read.
 * It only unlocks the page; every play is still checked in full.
 */
async function handleStatusAction(req: VercelRequest, res: VercelResponse) {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ isApprovedSubscriber: false });
  const known = await readKnownEntitlement(user.uid);
  if (!known) return res.status(503).json({ error: 'Not available now' });
  return res.status(200).json({ isApprovedSubscriber: known.isAdmin || known.isApprovedSubscriber });
}

/**
 * Admin only. With student ids: writes their approval to the list (`approved` = just approved, so nothing
 * needs to be read). Without ids: compares the whole list with the approved requests.
 */
async function handleSyncEntitlementsAction(
  req: VercelRequest,
  body: { studentIds?: unknown; approved?: boolean },
  res: VercelResponse
) {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (!(await isVideoAdmin(user))) return res.status(403).json({ error: 'Forbidden' });
  const studentIds = Array.isArray(body.studentIds)
    ? Array.from(
        new Set(body.studentIds.map((id) => sanitizeText(id, 128)).filter((id) => RTDB_KEY_RE.test(id)))
      ).slice(0, 200)
    : [];

  if (studentIds.length > 0) {
    if (body.approved === true) {
      await Promise.all(studentIds.map((id) => saveEntitlement(id, SUBSCRIBER)));
      return res.status(200).json({ synced: studentIds.length });
    }
    const requests = (await siteReader()).collection(`serviceRequests_${FINAL_REVIEW_SERVICE_ID}`);
    for (let i = 0; i < studentIds.length; i += 10) {
      const chunk = studentIds.slice(i, i + 10);
      const snap = await requests.where('studentId', 'in', chunk).get();
      const approved = new Set(
        snap.docs
          .filter((d) => isApprovedStatusValue(d.data()?.status))
          .map((d) => String(d.data()?.studentId || ''))
      );
      await Promise.all(chunk.map((id) => saveEntitlement(id, { isAdmin: false, isApprovedSubscriber: approved.has(id) })));
    }
    return res.status(200).json({ synced: studentIds.length });
  }

  return res.status(200).json(await repairList());
}

/**
 * Puts every approved student on the list, comparing with the site's copy in Supabase. Nobody is taken
 * off the list unless the main database itself says so.
 */
async function repairList(): Promise<Record<string, unknown>> {
  const sb = siteCopy();
  // Until the first copy is finished it does not receive new changes.
  if ((await siteMode(sb)) === 'off') return { skipped: true };
  const root = getTelemetryDb().ref(RTDB_CACHE_PREFIX);
  const now = Date.now();
  const lastRun = root.child('meta/listRepairedAt');
  if (now - Number((await lastRun.get()).val() || 0) < REPAIR_EVERY_MS) return { skipped: true };

  const [requests, list] = await Promise.all([
    copyReader(sb).collection(`serviceRequests_${FINAL_REVIEW_SERVICE_ID}`).where('status', 'in', ['completed', 'approved']).get(),
    root.child('entitlements').get(),
  ]);
  const approvedIds = new Set(
    requests.docs.map((d) => String(d.data()?.studentId || '')).filter((id) => RTDB_KEY_RE.test(id))
  );
  const { add, check } = planRepair((list.val() || {}) as Record<string, SavedEntitlement>, approvedIds, now);
  await Promise.all(add.map((id) => saveEntitlement(id, SUBSCRIBER)));
  let checked = 0;
  try {
    for (const id of check.slice(0, REPAIR_MAX_CHECKS)) {
      await saveEntitlement(id, await readMainEntitlement(await siteReader(), id));
      checked++;
    }
  } catch (err) {
    // They stay on the list until the main database answers, at the next run.
    console.warn('[finalReviewVideoAccess] list check stopped:', err instanceof Error ? err.message : err);
  }
  await lastRun.set(now);
  return { added: add.length, checked };
}
