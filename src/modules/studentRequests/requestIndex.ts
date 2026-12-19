// The student's request index: which services a student has requests in, kept on the student
// doc so the home page listens to those services only instead of querying all twelve on every visit
// (an empty query still costs a read). It holds service ids only, never statuses, so it can never
// show a stale status; a full scan now and then catches requests made by any path that skipped it.

export const ALL_REQUEST_SERVICE_IDS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] as const;

export const REQUEST_INDEX_RESCAN_MS = 7 * 24 * 60 * 60 * 1000;

export interface StudentRequestIndex {
  requestServiceIds?: unknown;
  requestIndexCheckedAt?: unknown;
}

export type RequestWatchPlan =
  | { mode: 'all' }
  | { mode: 'indexed'; serviceIds: string[] };

const knownServiceIds = (ids: unknown): string[] =>
  Array.isArray(ids)
    ? [...new Set(ids.map(String))].filter((id) => (ALL_REQUEST_SERVICE_IDS as readonly string[]).includes(id)).sort()
    : [];

/** Which services to listen to: every one until a full scan has built the index, and again once a week. */
export function planRequestWatch(student: StudentRequestIndex | null | undefined, nowMs: number): RequestWatchPlan {
  const checkedAt = student?.requestIndexCheckedAt;
  if (!Array.isArray(student?.requestServiceIds) || typeof checkedAt !== 'number') return { mode: 'all' };
  if (nowMs - checkedAt > REQUEST_INDEX_RESCAN_MS || checkedAt > nowMs + REQUEST_INDEX_RESCAN_MS) return { mode: 'all' };
  return { mode: 'indexed', serviceIds: knownServiceIds(student.requestServiceIds) };
}

/** A stable key for a plan, so the listeners are only replaced when the plan really changes. */
export function requestWatchKey(plan: RequestWatchPlan): string {
  return plan.mode === 'all' ? 'all' : `indexed:${plan.serviceIds.join(',')}`;
}

/** The services a finished scan found requests in. */
export function servicesWithRequests(requests: Array<{ serviceId?: unknown }>): string[] {
  return knownServiceIds(requests.map((r) => r.serviceId));
}
