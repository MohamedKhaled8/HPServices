/** Where the page's video element asks for a video that `public/frv-sw.js` takes straight from Google. */
export const GOOGLE_VIDEO_PATH = '/frv-direct/';
const SCRIPT = '/frv-sw.js';
const WAIT_MS = 4000;

const isInCharge = (): boolean => Boolean(navigator.serviceWorker.controller?.scriptURL.endsWith(SCRIPT));

async function start(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  let timer: number | undefined;
  let onChange: (() => void) | undefined;
  try {
    const inCharge = new Promise<boolean>((resolve) => {
      onChange = () => isInCharge() && resolve(true);
      navigator.serviceWorker.addEventListener('controllerchange', onChange);
      timer = window.setTimeout(() => resolve(false), WAIT_MS);
    });
    const started = navigator.serviceWorker.register(SCRIPT).then(async () => {
      if (isInCharge()) return true;
      // After a forced reload the browser leaves the page without its worker until it asks for it.
      (await navigator.serviceWorker.ready).active?.postMessage('frv-claim');
      return inCharge;
    });
    return await Promise.race([started, inCharge]);
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
    if (onChange) navigator.serviceWorker.removeEventListener('controllerchange', onChange);
  }
}

/** False where the browser cannot do it (some in-app browsers, private windows): the video then comes the older way. */
export const isGoogleVideoWorkerReady = (): Promise<boolean> => start();
