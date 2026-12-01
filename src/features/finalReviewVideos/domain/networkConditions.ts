import type { ConnectionQuality, NetworkSnapshot } from './types.ts';

const WEAK_TYPES = new Set(['slow-2g', '2g']);

export function classifyConnection(snapshot: NetworkSnapshot): ConnectionQuality {
  if (!snapshot.onLine) return 'offline';
  if (snapshot.saveData) return 'weak';
  if (snapshot.effectiveType && WEAK_TYPES.has(snapshot.effectiveType)) return 'weak';
  if (typeof snapshot.downlinkMbps === 'number' && snapshot.downlinkMbps > 0 && snapshot.downlinkMbps < 1) {
    return 'weak';
  }
  return 'online';
}

export function isOfflineFailure(error: unknown, onLine: boolean): boolean {
  if (!onLine) return true;
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error || '');
  if (name === 'AbortError' && !onLine) return true;
  return /failed to fetch|networkerror|offline|انقطع/i.test(message) && !onLine;
}
