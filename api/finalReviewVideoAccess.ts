import crypto from 'crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getAuth } from 'firebase-admin/auth';
import { siteReader } from './_siteDatabase.js';
import {
  applySecurityHeaders,
  getHmacSecret,
  getTelemetryDb,
  initTelemetryFirebaseAdmin,
  sanitizeText,
} from './telemetry/_shared.js';

const FINAL_REVIEW_SERVICE_ID = '8';
const FINAL_REVIEW_SOURCES_COLLECTION = 'finalReviewVideoSources';
const FINAL_REVIEW_VIDEOS_FOLDER_NAME = 'فيديوز';
// Long enough for a whole lecture: every 2 MB chunk is checked against it, so a short
// ticket cut videos off mid-watch. The player also asks for a new one if a chunk fails.
const STREAM_TOKEN_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours
const DEFAULT_FIREBASE_PROJECT_ID = 'hpservices-29a44';
const VIDEO_SOURCE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ENTITLEMENT_CACHE_TTL_MS = 60 * 1000; // 60 seconds
const RTDB_CACHE_PREFIX = 'finalReview_cache';
// Bump to fill the entitlement backup again from every approved Final Review request.
const ENTITLEMENTS_BACKFILL_VERSION = 1;
const RTDB_KEY_RE = /^[^.#$[\]/]{1,128}$/;

/** Static public Final Review videos (`videoId -> driveFileId`) that bypass Firestore completely. */
const STATIC_PUBLIC_DRIVE_SOURCES: Record<string, string> = {
  static_edtech_ch1_review: '1p2xw5Q6utWNO2MP0rmFmGmJPWTnM3kQt',
};

async function readRtdbSource(videoId: string): Promise<string | null> {
  try {
    const snap = await getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/sources/${videoId}`).get();
    const val = snap.val() as { driveFileId?: string } | null;
    return val?.driveFileId || null;
  } catch {
    return null;
  }
}

async function writeRtdbSource(videoId: string, driveFileId: string): Promise<void> {
  try {
    await getTelemetryDb()
      .ref(`${RTDB_CACHE_PREFIX}/sources/${videoId}`)
      .set({ driveFileId, updatedAt: Date.now() });
  } catch {
    // non-fatal cache write
  }
}

async function readRtdbEntitlement(
  uid: string
): Promise<{ isAdmin: boolean; isApprovedSubscriber: boolean } | null> {
  try {
    const snap = await getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/entitlements/${uid}`).get();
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

async function readRtdbPublicFlag(videoId: string): Promise<boolean> {
  try {
    const snap = await getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/publicVideos/${videoId}`).get();
    return snap.val() === true;
  } catch {
    return false;
  }
}

async function writeRtdbPublicMap(
  items: Array<{ id?: string; serviceId?: string; isPublic?: boolean }>
): Promise<void> {
  try {
    const map: Record<string, boolean> = {};
    for (const item of items) {
      if (item?.id && String(item?.serviceId || '') === FINAL_REVIEW_SERVICE_ID && item.isPublic === true) {
        map[item.id] = true;
      }
    }
    await getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/publicVideos`).set(map);
  } catch {
    // non-fatal cache write
  }
}

interface StudentCatalogSnapshot {
  items: Array<Record<string, unknown>>;
  folders: string[];
}

/** The student-safe part of `config/finalReviewVideos` (it holds no Drive file IDs). */
function toStudentCatalog(data: Record<string, unknown> | undefined): StudentCatalogSnapshot {
  const rawItems = Array.isArray(data?.items) ? (data!.items as Array<Record<string, unknown>>) : [];
  const items = rawItems.filter(
    (item) => item && String(item.serviceId || '') === FINAL_REVIEW_SERVICE_ID && item.isPublished !== false
  );
  const folders = Array.isArray(data?.folders)
    ? Array.from(new Set((data!.folders as unknown[]).map((f) => String(f || '').trim()).filter(Boolean)))
    : [];
  return { items, folders };
}

async function writeRtdbCatalog(snapshot: StudentCatalogSnapshot): Promise<void> {
  try {
    await getTelemetryDb()
      .ref(`${RTDB_CACHE_PREFIX}/catalog`)
      .set({ json: JSON.stringify(snapshot), updatedAt: Date.now() });
  } catch {
    // non-fatal cache write
  }
}

async function readRtdbCatalog(): Promise<StudentCatalogSnapshot | null> {
  try {
    const snap = await getTelemetryDb().ref(`${RTDB_CACHE_PREFIX}/catalog`).get();
    const val = snap.val() as { json?: string } | null;
    if (!val?.json) return null;
    const parsed = JSON.parse(val.json) as StudentCatalogSnapshot;
    return Array.isArray(parsed?.items) ? parsed : null;
  } catch {
    return null;
  }
}

const videoSourceCache = new Map<string, { driveFileId: string; expiresAt: number }>();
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

function getFirebaseProjectId(): string {
  return (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    DEFAULT_FIREBASE_PROJECT_ID
  );
}

function getFirebaseWebApiKey(): string {
  return (
    process.env.FIREBASE_API_KEY ||
    process.env.VITE_FIREBASE_API_KEY ||
    ''
  );
}

function isApprovedStatusValue(status: unknown): boolean {
  const normalized = String(status || '').trim().toLowerCase();
  return normalized === 'completed' || normalized === 'approved';
}

interface VerifiedUser {
  uid: string;
  email: string;
}

async function verifyIdTokenViaRest(idToken: string): Promise<VerifiedUser | null> {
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
    users?: Array<{ localId?: string; email?: string }>;
  };
  const user = data?.users?.[0];
  if (!user?.localId) return null;
  return { uid: user.localId, email: user.email || '' };
}

async function checkEntitlementViaFirestoreRest(
  uid: string,
  idToken: string
): Promise<{ isAdmin: boolean; isApprovedSubscriber: boolean }> {
  const projectId = getFirebaseProjectId();
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
  const headers = {
    Authorization: `Bearer ${idToken}`,
    'Content-Type': 'application/json',
  };

  // 1. Check admins/{uid}
  const adminRes = await fetch(`${baseUrl}/admins/${encodeURIComponent(uid)}`, { headers });
  if (adminRes.status === 429) {
    throw new Error('RESOURCE_EXHAUSTED: Firestore quota exceeded on admin check');
  }
  if (adminRes.ok) {
    return { isAdmin: true, isApprovedSubscriber: true };
  }

  // 2. Gather candidate studentIds (uid + optional legacyId from students/{uid})
  const candidateStudentIds = [uid];
  try {
    const studentRes = await fetch(`${baseUrl}/students/${encodeURIComponent(uid)}`, { headers });
    if (studentRes.ok) {
      const studentDoc = (await studentRes.json()) as {
        fields?: { legacyId?: { stringValue?: string } };
      };
      const legacyId = studentDoc?.fields?.legacyId?.stringValue;
      if (legacyId && legacyId !== uid) {
        candidateStudentIds.push(legacyId);
      }
    }
  } catch {
    // ignore legacyId lookup failure
  }

  // 3. Query serviceRequests_8 where studentId in candidateStudentIds
  const queryRes = await fetch(`${baseUrl}:runQuery`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: `serviceRequests_${FINAL_REVIEW_SERVICE_ID}` }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'studentId' },
            op: 'IN',
            value: {
              arrayValue: {
                values: candidateStudentIds.map((id) => ({ stringValue: id })),
              },
            },
          },
        },
      },
    }),
  });

  if (queryRes.status === 429) {
    throw new Error('RESOURCE_EXHAUSTED: Firestore quota exceeded on entitlement query');
  }
  if (!queryRes.ok) {
    return { isAdmin: false, isApprovedSubscriber: false };
  }

  const rows = (await queryRes.json()) as Array<{
    document?: { fields?: { status?: { stringValue?: string } } };
  }>;

  const isApprovedSubscriber = rows.some((row) =>
    isApprovedStatusValue(row?.document?.fields?.status?.stringValue)
  );

  return { isAdmin: false, isApprovedSubscriber };
}

async function getServerDriveAccessToken(): Promise<string> {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID || process.env.VITE_GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret =
    process.env.GOOGLE_DRIVE_CLIENT_SECRET || process.env.VITE_GOOGLE_DRIVE_CLIENT_SECRET;
  const refreshToken =
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN || process.env.VITE_GOOGLE_DRIVE_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Google Drive credentials missing on server');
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

  const data = (await tokenRes.json()) as { access_token: string };
  return data.access_token;
}

async function resolveDriveFileIdViaCatalogFallback(
  videoId: string,
  idToken: string
): Promise<string | null> {
  const projectId = getFirebaseProjectId();
  const catalogUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/config/finalReviewVideos`;
  const catalogRes = await fetch(catalogUrl, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!catalogRes.ok) return null;

  const docJson = (await catalogRes.json()) as {
    fields?: {
      items?: {
        arrayValue?: {
          values?: Array<{
            mapValue?: {
              fields?: Record<string, { stringValue?: string }>;
            };
          }>;
        };
      };
    };
  };

  const items = docJson?.fields?.items?.arrayValue?.values || [];
  const match = items.find(
    (entry) =>
      entry?.mapValue?.fields?.id?.stringValue === videoId &&
      entry?.mapValue?.fields?.serviceId?.stringValue === FINAL_REVIEW_SERVICE_ID
  );

  const fileName = match?.mapValue?.fields?.fileName?.stringValue;
  if (!fileName) return null;

  const driveToken = await getServerDriveAccessToken();
  const escapedFolder = FINAL_REVIEW_VIDEOS_FOLDER_NAME.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const folderQuery = encodeURIComponent(
    `name = '${escapedFolder}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const folderRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${folderQuery}&fields=files(id)&pageSize=1`,
    { headers: { Authorization: `Bearer ${driveToken}` } }
  );
  if (!folderRes.ok) return null;
  const folderJson = (await folderRes.json()) as { files?: Array<{ id?: string }> };
  const folderId = folderJson?.files?.[0]?.id;
  if (!folderId) return null;

  const escapedFile = fileName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const fileQuery = encodeURIComponent(
    `name = '${escapedFile}' and '${folderId}' in parents and trashed = false`
  );
  const fileRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${fileQuery}&fields=files(id)&pageSize=1`,
    { headers: { Authorization: `Bearer ${driveToken}` } }
  );
  if (!fileRes.ok) return null;
  const fileJson = (await fileRes.json()) as { files?: Array<{ id?: string }> };
  return fileJson?.files?.[0]?.id || null;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applySecurityHeaders(req, res)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ authorized: false, error: 'Method not allowed' });
  }

  try {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    const body = (req.body || {}) as {
      videoId?: string;
      serviceId?: string;
      action?: string;
      studentIds?: unknown;
      force?: boolean;
    };
    const action = sanitizeText(body.action, 32);
    if (action === 'catalog') return await handleCatalogAction(res);
    if (action === 'status') return await handleStatusAction(idToken, res);
    if (action === 'syncEntitlements') return await handleSyncEntitlementsAction(idToken, body, res);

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

    let uid = '';
    let userEmail = '';
    let isAdmin = false;
    let isApprovedSubscriber = false;
    let isPublicVideo = false;
    let driveFileId: string | null = null;
    let adminSdkAvailable = false;

    try {
      initTelemetryFirebaseAdmin();
      adminSdkAvailable = true;
    } catch (adminErr: unknown) {
      adminSdkAvailable = false;
      console.warn(
        '[finalReviewVideoAccess] Admin SDK unavailable, using REST fallback:',
        adminErr instanceof Error ? adminErr.message : String(adminErr)
      );
    }

    if (adminSdkAvailable) {
      const db = await siteReader();
      try {
        const catalogSnap = await db.collection('config').doc('finalReviewVideos').get();
        if (catalogSnap.exists) {
          const items = (catalogSnap.data()?.items || []) as Array<{
            id?: string;
            serviceId?: string;
            isPublic?: boolean;
          }>;
          isPublicVideo = items.some(
            (item) =>
              item?.id === videoId &&
              String(item?.serviceId || '') === FINAL_REVIEW_SERVICE_ID &&
              item?.isPublic === true
          );
          void writeRtdbPublicMap(items);
          void writeRtdbCatalog(toStudentCatalog(catalogSnap.data()));
        }
      } catch (catErr) {
        if (isFirestoreQuotaError(catErr)) {
          isPublicVideo = await readRtdbPublicFlag(videoId);
        } else {
          throw catErr;
        }
      }
    } else {
      const projectId = getFirebaseProjectId();
      const catalogRes = await fetch(
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/config/finalReviewVideos`,
        idToken ? { headers: { Authorization: `Bearer ${idToken}` } } : undefined
      );
      if (catalogRes.ok) {
        const catalogJson = (await catalogRes.json()) as {
          fields?: { items?: { arrayValue?: { values?: Array<{ mapValue?: { fields?: Record<string, { stringValue?: string; booleanValue?: boolean }> } }> } } };
        };
        const values = catalogJson?.fields?.items?.arrayValue?.values || [];
        isPublicVideo = values.some((entry) => {
          const f = entry?.mapValue?.fields;
          return (
            f?.id?.stringValue === videoId &&
            String(f?.serviceId?.stringValue || '') === FINAL_REVIEW_SERVICE_ID &&
            f?.isPublic?.booleanValue === true
          );
        });
      }
    }

    if (!idToken && !isPublicVideo) {
      return res.status(401).json({
        authorized: false,
        reason: 'يرجى تسجيل الدخول أولاً.',
      });
    }

    const isLocalOrDev = !process.env.VERCEL || process.env.NODE_ENV !== 'production';

    if (adminSdkAvailable) {
      if (isPublicVideo && !idToken) {
        uid = 'public';
      } else {
        let decoded: { uid: string; email?: string } | undefined;
        try {
          decoded = await getAuth().verifyIdToken(idToken);
        } catch (authErr: unknown) {
          const authMsg = authErr instanceof Error ? authErr.message : String(authErr);
          console.error('[finalReviewVideoAccess] verifyIdToken failed:', authMsg);
          if (!isPublicVideo) {
            return res.status(401).json({
              authorized: false,
              reason: 'انتهت جلسة تسجيل الدخول. يرجى إعادة تسجيل الدخول.',
              ...(isLocalOrDev ? { detail: authMsg } : {}),
            });
          }
        }
        if (decoded) {
          uid = decoded.uid;
          userEmail = decoded.email || '';
        } else {
          uid = 'public';
        }
      }

      const db = await siteReader();
      const now = Date.now();
      if (!isPublicVideo) {
        const cachedEnt = entitlementCache.get(uid);
        if (cachedEnt && cachedEnt.expiresAt > now) {
          isAdmin = cachedEnt.isAdmin;
          isApprovedSubscriber = cachedEnt.isApprovedSubscriber;
        } else {
          try {
            const adminSnap = await db.collection('admins').doc(uid).get();
            isAdmin = adminSnap.exists;

            if (!isAdmin) {
              const candidateStudentIds = [uid];
              try {
                const studentSnap = await db.collection('students').doc(uid).get();
                const legacyId = studentSnap.data()?.legacyId;
                if (typeof legacyId === 'string' && legacyId && legacyId !== uid) {
                  candidateStudentIds.push(legacyId);
                }
              } catch {
                // ignore legacyId lookup failure
              }

              const reqSnap = await db
                .collection(`serviceRequests_${FINAL_REVIEW_SERVICE_ID}`)
                .where('studentId', 'in', candidateStudentIds)
                .get();

              isApprovedSubscriber = reqSnap.docs.some((docSnap) =>
                isApprovedStatusValue(docSnap.data()?.status)
              );
            }

            entitlementCache.set(uid, {
              isAdmin,
              isApprovedSubscriber,
              expiresAt: now + ENTITLEMENT_CACHE_TTL_MS,
            });
            void writeRtdbEntitlement(uid, isAdmin, isApprovedSubscriber);
          } catch (entErr) {
            if (!isFirestoreQuotaError(entErr)) throw entErr;
            const rtdbEnt = await readRtdbEntitlement(uid);
            if (!rtdbEnt) throw entErr;
            isAdmin = rtdbEnt.isAdmin;
            isApprovedSubscriber = rtdbEnt.isApprovedSubscriber;
          }
        }
      }

      if (isAdmin || isApprovedSubscriber || isPublicVideo) {
        const cachedSource = videoSourceCache.get(videoId);
        if (cachedSource && cachedSource.expiresAt > now) {
          driveFileId = cachedSource.driveFileId;
        } else {
          try {
            const sourceSnap = await db.collection(FINAL_REVIEW_SOURCES_COLLECTION).doc(videoId).get();
            if (sourceSnap.exists) {
              const sourceData = sourceSnap.data() as { serviceId?: string; driveFileId?: string };
              if (String(sourceData?.serviceId || '') === FINAL_REVIEW_SERVICE_ID && sourceData?.driveFileId) {
                driveFileId = sourceData.driveFileId;
                videoSourceCache.set(videoId, {
                  driveFileId,
                  expiresAt: now + VIDEO_SOURCE_CACHE_TTL_MS,
                });
                void writeRtdbSource(videoId, driveFileId);
              }
            }
          } catch (srcErr) {
            if (!isFirestoreQuotaError(srcErr)) throw srcErr;
            driveFileId = await readRtdbSource(videoId);
          }
          if (!driveFileId) {
            driveFileId = await readRtdbSource(videoId);
          }
        }
      }
    } else {
      // Fallback when Firebase Admin service account env vars are not configured on server
      if (isPublicVideo && !idToken) {
        uid = 'public';
      } else {
        const verified = idToken ? await verifyIdTokenViaRest(idToken) : null;
        if (!verified && !isPublicVideo) {
          return res.status(401).json({
            authorized: false,
            reason: 'انتهت جلسة تسجيل الدخول. يرجى إعادة تسجيل الدخول.',
          });
        }
        if (verified) {
          uid = verified.uid;
          userEmail = verified.email;
          const entitlement = await checkEntitlementViaFirestoreRest(uid, idToken);
          isAdmin = entitlement.isAdmin;
          isApprovedSubscriber = entitlement.isApprovedSubscriber;
        } else {
          uid = 'public';
        }
      }

      if (isAdmin || isApprovedSubscriber || isPublicVideo) {
        driveFileId = await resolveDriveFileIdViaCatalogFallback(videoId, idToken);
      }
    }

    if (!isAdmin && !isApprovedSubscriber && !isPublicVideo) {
      return res.status(403).json({
        authorized: false,
        reason: 'للمشتركين فقط — اشترك في خدمة المراجعة النهائية وانتظر الموافقة لفتح الفيديو',
      });
    }

    if (!driveFileId) {
      return res.status(404).json({
        authorized: false,
        reason: 'تعذر العثور على مصدر الفيديو.',
      });
    }

    const exp = Date.now() + STREAM_TOKEN_TTL_MS;
    const streamToken = signFinalReviewStreamToken({
      uid,
      videoId,
      serviceId: FINAL_REVIEW_SERVICE_ID,
      driveFileId,
      exp,
    });

    const watermarkLabel = sanitizeText(userEmail || uid.slice(0, 8), 80);

    return res.status(200).json({
      authorized: true,
      streamUrl: `/api/finalReviewVideoStream?token=${encodeURIComponent(streamToken)}`,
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
        reason: 'تم تجاوز الحد اليومي لقاعدة البيانات مؤقتاً. يرجى المحاولة بعد قليل.',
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

/** Video list for students whose own Firestore read failed: Firestore first, then the backup. */
async function handleCatalogAction(res: VercelResponse) {
  let snapshot: StudentCatalogSnapshot | null = null;
  try {
    initTelemetryFirebaseAdmin();
    const snap = await (await siteReader()).collection('config').doc('finalReviewVideos').get();
    snapshot = toStudentCatalog(snap.exists ? snap.data() : undefined);
    if (snap.exists) void writeRtdbCatalog(snapshot);
  } catch (err) {
    console.warn(
      '[finalReviewVideoAccess] catalog via Firestore failed, using backup:',
      err instanceof Error ? err.message : String(err)
    );
  }
  if (!snapshot) snapshot = await readRtdbCatalog();
  if (!snapshot) {
    return res.status(503).json({ error: 'تعذر تحميل قائمة الفيديوهات مؤقتاً.' });
  }
  return res.status(200).json(snapshot);
}

/**
 * Whether the signed-in student is an approved subscriber, read from the backup only so it
 * costs no Firestore reads. It only unlocks the page; every play is still checked in full.
 */
async function handleStatusAction(idToken: string, res: VercelResponse) {
  if (!idToken) return res.status(401).json({ isApprovedSubscriber: false });
  try {
    initTelemetryFirebaseAdmin();
    const decoded = await getAuth().verifyIdToken(idToken);
    const ent = await readRtdbEntitlement(decoded.uid);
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
  idToken: string,
  body: { studentIds?: unknown; force?: boolean },
  res: VercelResponse
) {
  if (!idToken) return res.status(401).json({ error: 'Unauthorized' });
  initTelemetryFirebaseAdmin();
  let callerUid = '';
  try {
    callerUid = (await getAuth().verifyIdToken(idToken)).uid;
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const db = await siteReader();
  if (!(await db.collection('admins').doc(callerUid).get()).exists) {
    return res.status(403).json({ error: 'Forbidden' });
  }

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
