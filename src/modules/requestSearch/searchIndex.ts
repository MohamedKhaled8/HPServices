import {
  arrayUnion,
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  startAfter,
  writeBatch,
  type FieldValue,
  type QueryConstraint
} from 'firebase/firestore';
import { db } from '../../config/firebase';
import { requestSearchKeywords } from './searchKeywords';

const readyRef = () => doc(db, 'metadata', 'requests_search');

/**
 * The search words to save next to a request's data. They are only ever added, so saving part of the
 * data keeps the rest; a word left from an old name is harmless, results are matched again on screen.
 */
export const searchKeywordsField = (data: unknown, studentId?: unknown): { searchKeywords?: FieldValue } => {
  const words = requestSearchKeywords(data as Record<string, unknown>, studentId);
  return words.length > 0 ? { searchKeywords: arrayUnion(...words) } : {};
};

let readyServices: Promise<ReadonlySet<string>> | null = null;

/** The services whose old requests were all given their search words. Read once per page load. */
export const loadSearchReadyServices = (): Promise<ReadonlySet<string>> => {
  readyServices ??= getDoc(readyRef())
    .then((snap) => new Set<string>(((snap.data()?.readyServiceIds as unknown[]) ?? []).map(String)))
    .catch((err) => {
      readyServices = null;
      throw err;
    });
  return readyServices;
};

/**
 * Gives every request of a service its search words, then marks the service as ready. One read per
 * request, and one write for each that lacks a word, so running it again only fills what is missing.
 */
export const prepareServiceSearch = async (serviceId: string): Promise<{ read: number; written: number }> => {
  const requests = collection(db, `serviceRequests_${serviceId}`);
  const pageSize = 200;
  let read = 0;
  let written = 0;
  let after: QueryConstraint[] = [];

  for (;;) {
    const page = await getDocs(query(requests, orderBy(documentId()), ...after, limit(pageSize)));
    const batch = writeBatch(db);
    let changes = 0;
    page.docs.forEach((d) => {
      const saved = new Set((d.data().searchKeywords as string[] | undefined) ?? []);
      const lacking = requestSearchKeywords(d.data().data, d.data().studentId).filter((w) => !saved.has(w));
      if (lacking.length === 0) return;
      batch.update(d.ref, { searchKeywords: arrayUnion(...lacking) });
      changes++;
    });
    if (changes > 0) await batch.commit();
    read += page.size;
    written += changes;
    if (page.size < pageSize) break;
    after = [startAfter(page.docs[page.docs.length - 1])];
  }

  await setDoc(readyRef(), { readyServiceIds: arrayUnion(serviceId) }, { merge: true });
  readyServices = null;
  return { read, written };
};
