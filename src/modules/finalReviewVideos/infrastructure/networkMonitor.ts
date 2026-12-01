import type { NetworkHealthSnapshot, VideoUploadErrorKind } from '../domain/types.ts';

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function getNavigatorConnection(): NetworkInformationLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  return nav.connection || nav.mozConnection || nav.webkitConnection;
}

export function isWeakNetworkInfo(conn: NetworkInformationLike | undefined): boolean {
  if (!conn) return false;
  if (conn.saveData) return true;
  if (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g' || conn.effectiveType === '3g') {
    return true;
  }
  if (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 1.5) {
    return true;
  }
  if (typeof conn.rtt === 'number' && conn.rtt > 400) {
    return true;
  }
  return false;
}

export function getNetworkHealthSnapshot(): NetworkHealthSnapshot {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const conn = getNavigatorConnection();
  return {
    isOnline,
    isWeakConnection: isWeakNetworkInfo(conn),
    effectiveType: conn?.effectiveType,
    downlinkMbps: conn?.downlink,
    rttMs: conn?.rtt,
    saveData: conn?.saveData,
  };
}

export function subscribeToNetworkHealth(
  onChange: (snapshot: NetworkHealthSnapshot) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const notify = () => onChange(getNetworkHealthSnapshot());
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);

  const conn = getNavigatorConnection();
  conn?.addEventListener?.('change', notify);

  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
    conn?.removeEventListener?.('change', notify);
  };
}

export class VideoUploadOperationError extends Error {
  public readonly kind: VideoUploadErrorKind;
  public readonly resumableSessionUri: string | null;
  public readonly bytesUploaded: number;

  constructor(
    message: string,
    kind: VideoUploadErrorKind,
    options?: {
      resumableSessionUri?: string | null;
      bytesUploaded?: number;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = 'VideoUploadOperationError';
    this.kind = kind;
    this.resumableSessionUri = options?.resumableSessionUri ?? null;
    this.bytesUploaded = options?.bytesUploaded ?? 0;
    if (options?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export function classifyUploadFailure(error: unknown, isOnlineNow?: boolean): VideoUploadErrorKind {
  if (error instanceof VideoUploadOperationError) {
    return error.kind;
  }
  const online = isOnlineNow ?? (typeof navigator !== 'undefined' ? navigator.onLine !== false : true);
  if (!online) return 'offline';

  const errObj = error as { name?: string; message?: string; status?: number } | null;
  const name = String(errObj?.name || '');
  const msg = String(errObj?.message || '').toLowerCase();

  if (name === 'AbortError' || msg.includes('abort') || msg.includes('cancel')) {
    return 'aborted';
  }
  if (msg.includes('timeout') || msg.includes('انتهت مهلة')) {
    return 'timeout';
  }
  if (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network error') ||
    msg.includes('connection') ||
    msg.includes('err_internet_disconnected')
  ) {
    return online ? 'network_drop' : 'offline';
  }
  if (errObj?.status === 401 || errObj?.status === 403 || msg.includes('401') || msg.includes('token')) {
    return 'auth';
  }
  return 'unknown';
}
