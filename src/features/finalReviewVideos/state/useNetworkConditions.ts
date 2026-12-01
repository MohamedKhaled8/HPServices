import { useEffect, useState } from 'react';
import { classifyConnection } from '../domain/networkConditions.ts';
import type { ConnectionQuality, NetworkSnapshot } from '../domain/types.ts';

interface NetworkInformation extends EventTarget {
  effectiveType?: string;
  downlink?: number;
  saveData?: boolean;
}

function readSnapshot(): NetworkSnapshot {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  return {
    onLine: navigator.onLine,
    effectiveType: connection?.effectiveType,
    downlinkMbps: connection?.downlink,
    saveData: connection?.saveData,
  };
}

export function useNetworkConditions(): { quality: ConnectionQuality; snapshot: NetworkSnapshot } {
  const [snapshot, setSnapshot] = useState<NetworkSnapshot>(() =>
    typeof navigator === 'undefined' ? { onLine: true } : readSnapshot()
  );

  useEffect(() => {
    const update = () => setSnapshot(readSnapshot());
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
    connection?.addEventListener('change', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      connection?.removeEventListener('change', update);
    };
  }, []);

  return { quality: classifyConnection(snapshot), snapshot };
}
