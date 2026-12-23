import { collection, getDocs, limit, query } from 'firebase/firestore';
import { db } from '../config/firebase.ts';

let answer: Promise<boolean> | null = null;

/**
 * Whether the old shared `serviceRequests` collection holds anything. It is empty today, and asking it
 * again for every service and filter costs a read each time, so it is asked once per page load.
 * When unsure (offline or an error) it says yes, so old requests are never hidden.
 */
export const hasLegacyRequests = (): Promise<boolean> => {
  answer ??= getDocs(query(collection(db, 'serviceRequests'), limit(1)))
    .then((snap) => {
      if (!snap.empty) return true;
      if (!snap.metadata.fromCache) return false;
      answer = null;
      return true;
    })
    .catch(() => {
      answer = null;
      return true;
    });
  return answer;
};
