/**
 * Dev-only access guards for Final Review videos / Exams content.
 *
 * Rules implemented here:
 *  - DevTools shortcuts (F12 / Ctrl+Shift+I|J|C|E / Cmd+Opt+...) are blocked while DEV=true.
 *  - Context menu is suppressed while DEV=true.
 *
 * IMPORTANT: these guards are intentionally DEV-ONLY (import.meta.env.DEV).
 * In production the function returns immediately (no listeners, no DOM changes).
 */

const FINAL_REVIEW_DEV_ACCESS_ENV_FLAG = '__finalReviewDevAccessGuarded__';

const DEVTOOLS_BLOCKED_KEYS: Record<string, boolean> = {
  // Single keys with Ctrl/Cmd (Chrome / Edge / Firefox / Safari).
  i: true,
  j: true,
  c: true,
  e: true,
};

export const isFinalReviewDevAccessEnabled = (): boolean => {
  try {
    const env = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env;
    return Boolean(env?.DEV);
  } catch {
    return false;
  }
};

export const isFinalReviewDevToolsCombo = (event: {
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
}): boolean => {
  const key = String(event.key || '');
  if (key === 'F12') return true;
  if (event.ctrlKey || event.metaKey) {
    const normalized = key.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(DEVTOOLS_BLOCKED_KEYS, normalized)) {
      return true;
    }
  }
  return false;
};

interface DevGuardTarget {
  addEventListener(type: string, listener: (event: Event) => void, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: (event: Event) => void, options?: boolean | AddEventListenerOptions): void;
}

const resolveDevGuardTarget = (): DevGuardTarget | null => {
  if (typeof document !== 'undefined') return document;
  if (typeof window !== 'undefined') return window;
  return null;
};

export const installFinalReviewDevAccessGuards = (): (() => void) => {
  // Production (or test/SSR-like environments): keep the app fully accessible.
  const target = isFinalReviewDevAccessEnabled() ? resolveDevGuardTarget() : null;
  if (!target) return () => {};

  const onKeyDown = (event: Event) => {
    if (isFinalReviewDevToolsCombo(event as KeyboardEvent)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onContextMenu = (event: Event) => {
    event.preventDefault();
  };

  target.addEventListener('keydown', onKeyDown, true);
  target.addEventListener('contextmenu', onContextMenu, true);

  return () => {
    target.removeEventListener('keydown', onKeyDown, true);
    target.removeEventListener('contextmenu', onContextMenu, true);
  };
};
