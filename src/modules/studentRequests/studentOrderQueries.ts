// Which requests belong to a student, asked in as few questions as possible. Firestore bills a read for
// every question, even one that finds nothing, so ids and emails are asked for together, many students at once.

export interface OrderOwner {
  id?: string;
  email?: string;
  legacyId?: unknown;
}

export interface OwnerGroup<T extends OrderOwner> {
  students: T[];
  /** Values a request's `studentId` can have; older requests hold the email there. */
  studentIds: string[];
  /** Values a request's `data.email` can have. */
  emails: string[];
}

/** Firestore allows this many alternatives in one question. */
export const MAX_ALTERNATIVES = 30;

const unique = (values: string[]): string[] => [...new Set(values.filter(Boolean))];

const ownerKeys = (student: OrderOwner): { studentIds: string[]; emails: string[] } => {
  const typed = String(student.email || '').trim();
  const emails = unique([typed.toLowerCase(), typed]);
  const legacyId = typeof student.legacyId === 'string' ? student.legacyId : '';
  return { studentIds: unique([student.id || '', legacyId, ...emails]), emails };
};

/** Splits the students into groups that each fit in one question. */
export function groupOrderOwners<T extends OrderOwner>(students: T[]): OwnerGroup<T>[] {
  const groups: OwnerGroup<T>[] = [];
  for (const student of students) {
    const keys = ownerKeys(student);
    if (keys.studentIds.length === 0) continue;
    const last = groups[groups.length - 1];
    const studentIds = unique([...(last?.studentIds ?? []), ...keys.studentIds]);
    const emails = unique([...(last?.emails ?? []), ...keys.emails]);
    if (last && studentIds.length + emails.length <= MAX_ALTERNATIVES) {
      last.students.push(student);
      last.studentIds = studentIds;
      last.emails = emails;
    } else {
      groups.push({ students: [student], ...keys });
    }
  }
  return groups;
}
