/**
 * How Firestore values travel to and from the Supabase copy.
 * Dates are {"__ts": microseconds}; "now", "add 1", "add to list", "remove field" are {"__op": ...}.
 * The matching SQL is in supabase/migrations/20261224_site_fallback.sql.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Special write values (serverTimestamp(), increment(1)...) remembered when the page creates them. */
export const writeMarks = new WeakMap<object, (encodeValue: (v: unknown) => Json) => Json>();

interface TimestampLike {
  seconds: number;
  nanoseconds: number;
  toMillis: () => number;
}

const isTimestamp = (v: object): v is TimestampLike => typeof (v as TimestampLike).toMillis === 'function';

export function encode(value: unknown): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Unsupported field value: number');
    return value;
  }
  if (Array.isArray(value)) return value.map(encode);
  if (typeof value === 'object') {
    const mark = writeMarks.get(value);
    if (mark) return mark(encode);
    if (value instanceof Date) return { __ts: value.getTime() * 1000 };
    if (isTimestamp(value)) return { __ts: value.seconds * 1_000_000 + Math.floor(value.nanoseconds / 1000) };
    const proto = Object.getPrototypeOf(value);
    if (proto === null || proto === Object.prototype || proto.constructor?.name === 'Object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]));
    }
  }
  throw new Error(`Unsupported field value: ${value === undefined ? 'undefined' : typeof value}`);
}

export function decode(value: Json, makeTimestamp: (seconds: number, nanoseconds: number) => unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => decode(v, makeTimestamp));
  if (typeof value.__ts === 'number') {
    const seconds = Math.floor(value.__ts / 1_000_000);
    return makeTimestamp(seconds, (value.__ts - seconds * 1_000_000) * 1000);
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decode(v, makeTimestamp)]));
}

export type WriteOp =
  | { t: 'set' | 'merge' | 'update'; p: string; d: Json }
  | { t: 'delete'; p: string };

export interface ReadQuery {
  path?: string;
  parent?: string;
  where?: Json[];
  order?: [string, 'asc' | 'desc'][];
  limit?: number;
  after?: { v?: Json; id: string };
  count?: 1;
  tag?: string;
}

export interface ReadResult {
  docs?: { p: string; d: { [key: string]: Json } }[];
  count?: number;
  tag?: string;
  same?: boolean;
}
