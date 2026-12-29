/**
 * Final review videos: takes the video straight from Google with a permission that ends within the hour.
 * When Google does not answer, the same part of the
 * video comes from the site, so the student does not notice.
 *
 * It also opens the new address by itself when the host has paused this one. Everything else passes untouched.
 */
const NEW_ADDRESS = 'https://hpservices.vercel.app';
const PATH = '/frv-direct/';
const STREAM = '/api/finalReviewVideoStream';
const PART_BYTES = 4 * 1024 * 1024;
const HEADERS_WAIT_MS = 7000;
const GOOGLE_REST_MS = 2 * 60 * 1000;

const sources = new Map();
let googleRestsUntil = 0;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('message', (event) => {
  if (event.data === 'frv-claim') event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.mode === 'navigate' && self.location.origin !== NEW_ADDRESS) {
    event.respondWith(openPage(event.request, url));
    return;
  }
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PATH)) return;
  event.respondWith(sendVideo(event.request, decodeURIComponent(url.pathname.slice(PATH.length))));
});

/** The page as usual, or the same page on the new address once the host answers that this one is paused. */
async function openPage(request, url) {
  const res = await fetch(request);
  if (res.status < 402) return res;
  const code = res.headers.get('x-vercel-error') || (await res.clone().text().catch(() => ''));
  const paused = res.status === 402 || /DEPLOYMENT_(PAUSED|DISABLED)/.test(code);
  return paused ? Response.redirect(NEW_ADDRESS + url.pathname + url.search, 302) : res;
}

/** Gives up when no answer starts in time. Once it starts, the video may take as long as it needs. */
async function fetchInTime(url, options, signal) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), HEADERS_WAIT_MS);
  signal.addEventListener('abort', () => stop.abort(), { once: true });
  try {
    return await fetch(url, { ...options, signal: stop.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function askSite(ticket) {
  const res = await fetch(STREAM, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: ticket, google: true }),
    signal: AbortSignal.timeout(HEADERS_WAIT_MS),
  });
  if (!res.ok) throw new Error('source ' + res.status);
  return res.json();
}

async function sourceFor(ticket, again) {
  const known = sources.get(ticket);
  if (known && !again) {
    const source = await known;
    if (source.usableUntil > Date.now()) return source;
  }
  if (sources.get(ticket) === known) {
    const asked = askSite(ticket);
    sources.set(ticket, asked);
    asked.catch(() => sources.get(ticket) === asked && sources.delete(ticket));
    if (sources.size > 20) sources.delete(sources.keys().next().value);
  }
  return sources.get(ticket);
}

/** The part to send for a Range header, or null when it is outside the file. */
function partOf(range, size) {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(range || '');
  let start = 0;
  let wanted = size - 1;
  if (m && m[1]) {
    start = Number(m[1]);
    if (m[2]) wanted = Number(m[2]);
  } else if (m && m[2]) {
    start = Math.max(0, size - Number(m[2]));
  }
  if (start >= size || wanted < start) return null;
  return { start, end: Math.min(wanted, start + PART_BYTES - 1, size - 1) };
}

async function fromGoogle(request, ticket, again) {
  const { fileId, permission, size, mimeType } = await sourceFor(ticket, again);
  const part = partOf(request.headers.get('range'), size);
  if (!part) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const res = await fetchInTime(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${permission}`, Range: `bytes=${part.start}-${part.end}` },
      cache: 'no-store',
      credentials: 'omit',
    },
    request.signal
  );
  if (res.status !== 206) {
    if (res.body) res.body.cancel().catch(() => {});
    throw new Error('google ' + res.status);
  }
  return new Response(res.body, {
    status: 206,
    headers: {
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline',
      'Content-Length': String(part.end - part.start + 1),
      'Content-Range': `bytes ${part.start}-${part.end}/${size}`,
      'Content-Type': mimeType,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function sendVideo(request, ticket) {
  if (googleRestsUntil < Date.now()) {
    for (const again of [false, true]) {
      try {
        return await fromGoogle(request, ticket, again);
      } catch (err) {
        if (request.signal.aborted) throw err;
        // No answer at all: asking again would only keep the student waiting.
        if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) break;
      }
    }
    googleRestsUntil = Date.now() + GOOGLE_REST_MS;
  }
  const res = await fetch(`${STREAM}?token=${encodeURIComponent(ticket)}`, {
    headers: { Range: request.headers.get('range') || 'bytes=0-' },
    signal: request.signal,
  });
  // Rebuilt, so it carries no address of its own: the browser stops a video whose address changes midway.
  return new Response(res.body, { status: res.status, headers: res.headers });
}
