import {
  setDoc,
  increment,
  serverTimestamp
} from 'firebase/firestore';
import { getRequestsStatsDocRef } from './requestsStatsService';
import { applyAtomicCounterDelta } from '../utils/requestsPaginationCore';
import { logger } from '../utils/logger';

type CounterAction = Parameters<typeof applyAtomicCounterDelta>[1];

/**
 * Writes the counter change `applyAtomicCounterDelta` gives for one request,
 * so the "جديدة" counter follows the same rule as the "new" filter.
 */
const writeCounterDelta = async (
  serviceId: string,
  action: CounterAction,
  payload: { oldStatus?: string; newStatus?: string }
): Promise<void> => {
  // Start high enough that clamping at zero never hides a decrement.
  const base = { total: 1, pending: 1 };
  const next = applyAtomicCounterDelta(base, action, payload);
  const totalDelta = next.total - base.total;
  const pendingDelta = next.pending - base.pending;
  if (totalDelta === 0 && pendingDelta === 0) return;

  const update: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (totalDelta !== 0) {
    update.total = increment(totalDelta);
    update[`byService.${serviceId}.total`] = increment(totalDelta);
  }
  if (pendingDelta !== 0) {
    update[`byService.${serviceId}.pending`] = increment(pendingDelta);
  }
  await setDoc(getRequestsStatsDocRef(), update, { merge: true });
};

/** Atomically increments counters when a new request is submitted. */
export const atomicIncrementNewRequest = async (
  serviceId: string,
  status: string = 'pending'
): Promise<void> => {
  try {
    await writeCounterDelta(serviceId, 'create', { newStatus: status });
  } catch (error) {
    logger.warn('atomicIncrementNewRequest notice:', error);
  }
};

/** Atomically updates counters when a request status changes. Skipped when the old status is unknown. */
export const atomicUpdateStatusCount = async (
  serviceId: string,
  oldStatus?: string,
  newStatus?: string
): Promise<void> => {
  try {
    await writeCounterDelta(serviceId, 'status_change', { oldStatus, newStatus });
  } catch (error) {
    logger.warn('atomicUpdateStatusCount notice:', error);
  }
};

/** Atomically decrements counters when a request is deleted. */
export const atomicDecrementRequest = async (
  serviceId: string,
  status: string = 'pending'
): Promise<void> => {
  try {
    await writeCounterDelta(serviceId, 'delete', { oldStatus: status });
  } catch (error) {
    logger.warn('atomicDecrementRequest notice:', error);
  }
};
