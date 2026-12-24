/** The owner's rule: nobody using the site, student or admin, sees that a daily limit ran out. */
const LIMIT_WORDS =
  /quota|resource.?exhausted|rate.?limit|limit.?exceeded|\b429\b|too many requests|كوت[اه]|الحص[ةه] اليومي|الحد اليومي/i;

export const TRY_AGAIN_MESSAGE = 'تعذّر إتمام العملية الآن، جرّب مرة أخرى بعد لحظات.';

/** Use on any text that may come from another service's error before it is shown. */
export const withoutLimitWords = (text: string): string => (LIMIT_WORDS.test(text) ? TRY_AGAIN_MESSAGE : text);
