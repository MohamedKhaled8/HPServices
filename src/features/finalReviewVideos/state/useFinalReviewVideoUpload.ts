import { useCallback, useRef, useState } from 'react';
import { isOfflineFailure } from '../domain/networkConditions.ts';
import type { UploadPhase } from '../domain/types.ts';
import { assertTransition } from '../domain/uploadMachine.ts';
import { ensureVideosFolder } from '../infrastructure/driveVideosFolder.ts';
import { uploadVideoToFolder } from '../infrastructure/driveVideoUpload.ts';
import { saveFinalReviewVideo } from '../infrastructure/videoRepository.ts';
import { useNetworkConditions } from './useNetworkConditions.ts';

export interface VideoUploadController {
  phase: UploadPhase;
  progress: number;
  errorMessage: string | null;
  quality: ReturnType<typeof useNetworkConditions>['quality'];
  start: (file: File, title: string) => Promise<void>;
  retry: () => void;
  cancel: () => void;
  reset: () => void;
}

export function useFinalReviewVideoUpload(): VideoUploadController {
  const { quality, snapshot } = useNetworkConditions();
  const [phase, setPhase] = useState<UploadPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const phaseRef = useRef<UploadPhase>('idle');
  const abortRef = useRef<AbortController | null>(null);
  const userCancelRef = useRef(false);
  const pendingRef = useRef<{ file: File; title: string } | null>(null);

  const move = (next: UploadPhase) => {
    const resolved = assertTransition(phaseRef.current, next);
    phaseRef.current = resolved;
    setPhase(resolved);
  };

  const fail = (next: 'paused_offline' | 'error', message: string) => {
    if (phaseRef.current === 'idle' || phaseRef.current === 'success') {
      phaseRef.current = next;
      setPhase(next);
    } else {
      move(next);
    }
    setErrorMessage(message);
  };

  const start = useCallback(async (file: File, title: string) => {
    const trimmed = title.trim();
    if (!file || !trimmed) {
      fail('error', 'أدخل عنوان الفيديو واختر ملفاً');
      return;
    }
    pendingRef.current = { file, title: trimmed };
    userCancelRef.current = false;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const stopOnOffline = () => controller.abort();
    window.addEventListener('offline', stopOnOffline);

    try {
      if (!navigator.onLine) {
        fail('paused_offline', 'لا يوجد اتصال بالإنترنت. أعد المحاولة عند عودة الشبكة.');
        return;
      }
      if (phaseRef.current !== 'idle' && phaseRef.current !== 'error' && phaseRef.current !== 'paused_offline' && phaseRef.current !== 'success') {
        return;
      }
      if (phaseRef.current !== 'idle') move('idle');
      move('checking_folder');
      const folderId = await ensureVideosFolder(controller.signal);
      move('uploading');
      const uploaded = await uploadVideoToFolder(file, folderId, controller.signal, (event) => {
        if (event.total > 0) setProgress(Math.round((event.loaded / event.total) * 100));
      });
      move('saving_db');
      await saveFinalReviewVideo({ title: trimmed, folderId, uploaded });
      move('success');
      setErrorMessage(null);
      setProgress(100);
    } catch (error) {
      if (userCancelRef.current) {
        phaseRef.current = 'idle';
        setPhase('idle');
        setProgress(0);
        return;
      }
      if (isOfflineFailure(error, navigator.onLine) || !navigator.onLine) {
        fail('paused_offline', 'انقطع الاتصال أثناء الرفع. تقدم الرفع لم يُحفظ، ويمكنك إعادة المحاولة.');
        return;
      }
      const message = error instanceof Error ? error.message : 'تعذر رفع الفيديو';
      fail('error', message === 'AbortError' ? 'توقّف الرفع. أعد المحاولة.' : message);
    } finally {
      window.removeEventListener('offline', stopOnOffline);
    }
  }, []);

  const cancel = useCallback(() => {
    userCancelRef.current = true;
    abortRef.current?.abort();
    phaseRef.current = 'idle';
    setPhase('idle');
    setProgress(0);
    setErrorMessage(null);
  }, []);

  const retry = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    void start(pending.file, pending.title);
  }, [start]);

  const reset = useCallback(() => {
    phaseRef.current = 'idle';
    setPhase('idle');
    setProgress(0);
    setErrorMessage(null);
  }, []);

  return { phase, progress, errorMessage, quality: snapshot.onLine ? quality : 'offline', start, retry, cancel, reset };
}
