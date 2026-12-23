import { collection, query, where, or, getDocs } from 'firebase/firestore';
import { db } from '../config/firebase.ts';
import type { StudentData, ServiceRequest } from '../types/index.ts';
import { normalizePhone } from '../utils/requestsSearchCore.ts';
import { groupOrderOwners } from '../modules/studentRequests/studentOrderQueries.ts';
import { hasLegacyRequests } from './legacyRequests.ts';

const STORAGE_KEY = 'hp_student_order_counts_v1';
const memoryCache = new Map<string, number>();

export const doesRequestMatchStudent = (req: ServiceRequest, student: StudentData): boolean => {
  if (!student || !req) return false;
  if (student.id && req.studentId === student.id) return true;
  const legacyId = (student as unknown as Record<string, unknown>).legacyId;
  if (typeof legacyId === 'string' && legacyId && req.studentId === legacyId) return true;

  const sEmail = (student.email || '').trim().toLowerCase();
  if (sEmail) {
    const rStudentId = (req.studentId || '').trim().toLowerCase();
    const rEmail = String((req as unknown as Record<string, unknown>).email || '').trim().toLowerCase();
    const rDataEmail = String(req.data?.email || '').trim().toLowerCase();
    const rDataStudentEmail = String(req.data?.student_email || '').trim().toLowerCase();
    if (rStudentId === sEmail || rEmail === sEmail || rDataEmail === sEmail || rDataStudentEmail === sEmail) return true;
  }

  const sPhoneRaw = student.whatsappNumber || String((student as unknown as Record<string, unknown>).phone || '');
  const sPhone = normalizePhone(sPhoneRaw);
  if (sPhone && sPhone.length >= 8) {
    const phones = [
      req.data?.whatsapp_number, req.data?.whatsappNumber, req.data?.phone,
      req.data?.phone_whatsapp, req.data?.leader_whatsapp,
      (req as unknown as Record<string, unknown>).phone, (req as unknown as Record<string, unknown>).whatsapp
    ];
    for (const cp of phones) {
      if (cp != null) {
        const norm = normalizePhone(String(cp));
        if (norm && (norm === sPhone || norm.endsWith(sPhone) || sPhone.endsWith(norm))) return true;
      }
    }
  }

  const sNatId = String(student.nationalID || (student as unknown as Record<string, unknown>).national_id || '').trim();
  if (sNatId && sNatId.length >= 10) {
    const reqNatId = String(req.data?.national_id || req.data?.nationalID || req.data?.nationalId || '').trim();
    if (reqNatId && reqNatId === sNatId) return true;
  }
  return false;
};

const loadSessionCounts = (): Record<string, number> => {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.sessionStorage?.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (err) {
    console.warn('Failed reading student count sessionStorage:', err);
    return {};
  }
};

export const getCachedStudentRequestCount = (studentId: string): number | undefined => {
  if (!studentId) return undefined;
  if (memoryCache.has(studentId)) return memoryCache.get(studentId);
  const sess = loadSessionCounts();
  if (typeof sess[studentId] === 'number') {
    memoryCache.set(studentId, sess[studentId]);
    return sess[studentId];
  }
  return undefined;
};

export const syncStudentRequestCount = (studentId: string, count: number): void => {
  if (!studentId || typeof count !== 'number') return;
  memoryCache.set(studentId, count);
  try {
    if (typeof window !== 'undefined') {
      const sess = loadSessionCounts();
      sess[studentId] = count;
      window.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify(sess));
    }
  } catch (err) {
    console.warn('Failed persisting student count to sessionStorage:', err);
  }
};

export const clearStudentRequestCountCache = (): void => {
  memoryCache.clear();
  try {
    if (typeof window !== 'undefined') window.sessionStorage?.removeItem(STORAGE_KEY);
  } catch (err) {
    console.warn('Failed clearing student count cache:', err);
  }
};

const ORDER_SERVICE_IDS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];

/** The requests of these students in every service. `complete` is false when a service did not answer. */
export const fetchOrdersOfStudents = async (
  students: StudentData[]
): Promise<{ requests: ServiceRequest[]; complete: boolean }> => {
  const groups = groupOrderOwners(students);
  if (groups.length === 0) return { requests: [], complete: true };
  const collections = ORDER_SERVICE_IDS.map((id) => `serviceRequests_${id}`);
  if (await hasLegacyRequests()) collections.push('serviceRequests');

  let complete = true;
  const byKey = new Map<string, ServiceRequest>();
  await Promise.all(
    groups.flatMap((group) =>
      collections.map(async (name) => {
        const byStudentId = where('studentId', 'in', group.studentIds);
        const owned = group.emails.length > 0
          ? query(collection(db, name), or(byStudentId, where('data.email', 'in', group.emails)))
          : query(collection(db, name), byStudentId);
        try {
          (await getDocs(owned)).docs.forEach((d) => {
            const data = d.data();
            byKey.set(`${name}/${d.id}`, {
              ...data,
              id: d.id,
              createdAt: data.createdAt?.toDate?.()?.toISOString() || data.createdAt
            } as ServiceRequest);
          });
        } catch (err) {
          complete = false;
          console.warn(`Reading the students' requests in ${name} failed:`, err);
        }
      })
    )
  );
  return { requests: [...byKey.values()], complete };
};

export const fetchCountsForStudents = async (
  students: StudentData[]
): Promise<Map<string, number>> => {
  const uncached = students.filter((s) => s?.id && getCachedStudentRequestCount(s.id) === undefined);
  if (uncached.length === 0) return memoryCache;

  const { requests, complete } = await fetchOrdersOfStudents(uncached);
  // A service that did not answer would leave a count too low, so nothing is remembered.
  if (!complete) return memoryCache;
  uncached.forEach((student) => {
    const owned = new Set(requests.filter((r) => doesRequestMatchStudent(r, student)).map((r) => r.id));
    syncStudentRequestCount(student.id as string, owned.size);
  });
  return memoryCache;
};
