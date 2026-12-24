import { withoutLimitWords } from './limitWords.ts';

export const DEFAULT_ERROR_MESSAGE = 'حدث خطأ غير متوقع، يرجى المحاولة مرة أخرى.';

/**
 * Safely extracts a user-facing string message from an unknown error value
 * (e.g. Error instances, `{ code, message }` API payloads, or strings).
 * Never returns a raw object or `[object Object]`.
 */
export function toErrorMessage(
  err: unknown,
  fallback: string = DEFAULT_ERROR_MESSAGE
): string {
  if (typeof err === 'string') {
    const trimmed = err.trim();
    return trimmed.length > 0 ? withoutLimitWords(trimmed) : fallback;
  }

  if (err && typeof err === 'object') {
    const record = err as Record<string, unknown>;

    if (typeof record.message === 'string') {
      const trimmed = record.message.trim();
      if (trimmed.length > 0) return withoutLimitWords(trimmed);
    }

    if (typeof record.reason === 'string') {
      const trimmed = record.reason.trim();
      if (trimmed.length > 0) return withoutLimitWords(trimmed);
    }

    if ('error' in record && record.error !== undefined && record.error !== err) {
      const nested = toErrorMessage(record.error, '');
      if (nested.length > 0) return nested;
    }
  }

  return fallback;
}
