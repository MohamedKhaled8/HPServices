// Requests saved without a status cannot be asked for: the database has no "field is missing" filter.
// The only way to find them is to read the whole service, so what a scan finds is remembered and the
// scan is repeated only when their number changes. One such request used to cost a full read each time.

export interface MissingStatusDeps<T> {
  countMissing: () => Promise<number>;
  fetchByIds: (ids: string[]) => Promise<T[]>;
  scanAll: () => Promise<T[]>;
  idOf: (item: T) => string;
  isMissing: (item: T) => boolean;
  remembered: () => string[] | null;
  remember: (ids: string[]) => void;
}

export async function findMissingStatus<T>(deps: MissingStatusDeps<T>): Promise<T[]> {
  const expected = await deps.countMissing();
  if (expected <= 0) return [];

  const known = deps.remembered();
  if (known && known.length === expected) {
    const items = (await deps.fetchByIds(known)).filter(deps.isMissing);
    if (items.length === expected) return items;
  }

  const found = (await deps.scanAll()).filter(deps.isMissing);
  deps.remember(found.map(deps.idOf));
  return found;
}
