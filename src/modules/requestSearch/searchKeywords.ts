// The words a request can be found by, kept on the request itself so a search asks the database for
// the matching requests only. Without them a search had to download every request of the service.

export const REQUEST_KEYWORD_MAX_LENGTH = 30;
const MIN_NAME_LENGTH = 2;
const MIN_NUMBER_LENGTH = 3;

export const toAsciiDigits = (text: string): string =>
  text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

const cleanText = (text: unknown): string =>
  toAsciiDigits(String(text ?? ''))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[ىي]/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();

/** Local Egyptian form: +20 / 0020 / 20 become a leading 0. */
const cleanPhone = (text: unknown): string => {
  const digits = toAsciiDigits(String(text ?? '')).replace(/\D/g, '');
  if (digits.startsWith('0020')) return `0${digits.slice(4)}`;
  if (digits.startsWith('20') && digits.length === 12) return `0${digits.slice(2)}`;
  if (digits.startsWith('1') && digits.length === 10) return `0${digits}`;
  return digits;
};

const addPrefixes = (into: Set<string>, text: string, minLength: number): void => {
  const longest = Math.min(text.length, REQUEST_KEYWORD_MAX_LENGTH);
  for (let end = minLength; end <= longest; end++) into.add(text.slice(0, end).trimEnd());
};

/** Every start of the name, from each of its words on: "احمد محمد علي", "محمد علي" and "علي". */
const addName = (into: Set<string>, name: unknown): void => {
  const words = cleanText(name).split(' ').filter(Boolean);
  words.forEach((_, start) => addPrefixes(into, words.slice(start).join(' '), MIN_NAME_LENGTH));
};

export function requestSearchKeywords(data: Record<string, unknown> | null | undefined, studentId?: unknown): string[] {
  const d = data || {};
  const words = new Set<string>();
  [d.full_name_arabic, d.full_name, d.name, d.studentName, d.clientName, d.full_name_english].forEach((n) => addName(words, n));
  addPrefixes(words, toAsciiDigits(String(d.national_id ?? '')).replace(/\D/g, ''), MIN_NUMBER_LENGTH);
  [d.whatsapp_number, d.phone_whatsapp, d.phone, d.phoneNumber].forEach((p) => addPrefixes(words, cleanPhone(p), MIN_NUMBER_LENGTH));
  addPrefixes(words, cleanText(d.email), MIN_NUMBER_LENGTH);
  const id = String(studentId ?? '').trim().toLowerCase();
  if (id) words.add(id.slice(0, REQUEST_KEYWORD_MAX_LENGTH));
  words.delete('');
  return [...words];
}

/** What the admin typed, in the form the words are kept in; empty when it is too short to search for. */
export function requestSearchKeyword(typed: string): string {
  const text = cleanText(typed);
  const isNumber = /^[+\d][\d\s()-]*$/.test(text);
  if (isNumber) {
    const digits = cleanPhone(text);
    if (digits.length < MIN_NUMBER_LENGTH) return '';
    // No national ID starts with 1, so this is a phone typed without its leading 0.
    return (digits.startsWith('1') && digits.length < 11 ? `0${digits}` : digits).slice(0, REQUEST_KEYWORD_MAX_LENGTH);
  }
  return text.length < MIN_NAME_LENGTH ? '' : text.slice(0, REQUEST_KEYWORD_MAX_LENGTH).trimEnd();
}
