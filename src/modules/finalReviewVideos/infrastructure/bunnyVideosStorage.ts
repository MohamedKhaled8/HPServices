import { DetailedError, Upload } from 'tus-js-client';
import { requestBunnyUpload } from './videoAccessClient.ts';
import { VideoUploadOperationError, classifyUploadFailure } from './networkMonitor.ts';

/** One file on its way to Bunny. Sending it again continues from where it stopped. */
export interface BunnyUpload {
  file: File;
  bunnyId: string;
  send(signal: AbortSignal, onProgress: (sent: number, total: number) => void): Promise<void>;
}

/** Prepares a place for the file on Bunny, or null when Bunny does not take it now. */
export async function prepareBunnyUpload(file: File, videoId: string, title: string): Promise<BunnyUpload | null> {
  const ticket = await requestBunnyUpload(videoId, title);
  if (!ticket) return null;
  const upload = new Upload(file, {
    endpoint: 'https://video.bunnycdn.com/tusupload',
    retryDelays: [0, 3000, 5000, 10000, 20000],
    storeFingerprintForResuming: false,
    headers: {
      AuthorizationSignature: ticket.signature,
      AuthorizationExpire: String(ticket.expires),
      VideoId: ticket.bunnyId,
      LibraryId: ticket.libraryId,
    },
    metadata: { filetype: file.type || 'video/mp4', title },
  });
  let sent = 0;
  return {
    file,
    bunnyId: ticket.bunnyId,
    send: (signal, onProgress) =>
      new Promise<void>((resolve, reject) => {
        const stop = () => {
          void upload.abort().catch(() => {});
          reject(new VideoUploadOperationError('تم إلغاء رفع الفيديو.', 'aborted', { bytesUploaded: sent }));
        };
        if (signal.aborted) return stop();
        signal.addEventListener('abort', stop, { once: true });
        upload.options.onProgress = (bytes, total) => {
          sent = bytes;
          onProgress(bytes, total || file.size);
        };
        upload.options.onSuccess = () => {
          signal.removeEventListener('abort', stop);
          resolve();
        };
        upload.options.onError = (err) => {
          signal.removeEventListener('abort', stop);
          // Refused, not cut off: this place cannot be used any more, so trying again needs a new one.
          const status = (err instanceof DetailedError && err.originalResponse?.getStatus()) || 0;
          const kind = status >= 400 && status < 500 ? 'auth' : classifyUploadFailure(err);
          reject(
            new VideoUploadOperationError(
              kind === 'offline'
                ? 'انقطع الاتصال بالإنترنت أثناء الرفع. يمكنك استئناف الرفع عند عودة الشبكة.'
                : 'انقطع الاتصال أثناء رفع الفيديو. اضغط «إعادة المحاولة» لاستكمال الرفع.',
              kind === 'unknown' ? 'network_drop' : kind,
              { bytesUploaded: sent, cause: err }
            )
          );
        };
        upload.start();
      }),
  };
}
