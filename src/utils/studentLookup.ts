/** Unique student ids that are not loaded yet and not in any of the `skip` sets. */
export const collectMissingStudentIds = (
  ids: Array<string | undefined>,
  loaded: Record<string, unknown>,
  skip: Array<Set<string>> = []
): string[] => {
  const missing = new Set<string>();
  for (const id of ids) {
    if (!id || loaded[id] || skip.some((set) => set.has(id))) continue;
    missing.add(id);
  }
  return [...missing];
};
