type StoredStudent = Record<string, unknown> | undefined;

const text = (value: unknown): string => String(value ?? '').trim();

/**
 * Whether what was typed at sign-in is what the student's own entry holds. Someone who is not signed in
 * may only set a password that passes this. An entry without a password proves nothing by itself.
 */
export function isStudentsOwnSecret(student: StoredStudent, typed: string): boolean {
  if (!student || !typed) return false;
  const known = [student.password, student.nationalID || student.national_id, student.whatsappNumber || student.phone];
  return known.map(text).some((value) => value !== '' && value === typed);
}
