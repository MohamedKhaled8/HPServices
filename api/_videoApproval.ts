/**
 * Rules for the list of approved Final Review subscribers. The list is kept in the Realtime
 * Database, so looking a student up in it does not count towards Firestore's daily limit.
 */
export interface Entitlement {
  isAdmin: boolean;
  isApprovedSubscriber: boolean;
}
export interface SavedEntitlement extends Entitlement {
  updatedAt: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Every change of an approval is written to the list, so a "yes" stays valid. Admin rights are asked again every day. */
export function isEnough(known: SavedEntitlement | null, now: number): boolean {
  return Boolean(known && (known.isApprovedSubscriber || (known.isAdmin && now - known.updatedAt < DAY_MS)));
}

/**
 * Compares the list with the approved requests. `add`: approved but not on the list.
 * `check`: on the list without an approved request, to be confirmed before anyone is taken off.
 * An answer from the last day is left alone: the copy may not have that change yet.
 */
export function planRepair(
  saved: Record<string, SavedEntitlement>,
  approvedIds: ReadonlySet<string>,
  now: number
): { add: string[]; check: string[] } {
  const isOld = (id: string) => now - Number(saved[id].updatedAt || 0) > DAY_MS;
  return {
    add: [...approvedIds].filter(
      (id) => !saved[id] || (!saved[id].isApprovedSubscriber && !saved[id].isAdmin && isOld(id))
    ),
    check: Object.keys(saved).filter((id) => saved[id].isApprovedSubscriber && !approvedIds.has(id) && isOld(id)),
  };
}
