/**
 * 1. Final review videos: takes the video straight from Google with a permission that ends within the hour.
 *    When Google does not answer, the same part of the video comes from the site, so the student does not notice.
 * 2. When the host pauses the whole site, the same address keeps working for everyone who opened it before:
 *    the pages and the site's own functions then come from its copy on the second server.
 */
const COPY = 'https://mohamedkhaled0551-hpservices-backend.hf.space';
/** How long the first host is left alone after it was found paused. */
const PAUSED_MS = 5 * 60 * 1000;
const PATH = '/frv-direct/';
const STREAM = '/api/finalReviewVideoStream';
const PART_BYTES = 4 * 1024 * 1024;
const HEADERS_WAIT_MS = 7000;
const GOOGLE_REST_MS = 2 * 60 * 1000;

const sources = new Map();
let googleRestsUntil = 0;
let pausedUntil = 0;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('message', (event) => {
  if (event.data === 'frv-claim') event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith(PATH)) {
    event.respondWith(sendVideo(event.request, decodeURIComponent(url.pathname.slice(PATH.length))));
    return;
  }
  // A video that plays without this worker is made of many parts, which must reach the page as they are.
  if (event.request.headers.has('range') && pausedUntil < Date.now()) return;
  event.respondWith(siteFetch(event.request));
});

/** Whether the host itself answered that the site is paused. The site's own errors never count. */
async function isPaused(res) {
  const code = res.headers.get('x-vercel-error') || '';
  if (/^DEPLOYMENT_(PAUSED|DISABLED)/.test(code) || res.status === 402) return true;
  if (res.status !== 503 || code || (res.headers.get('content-type') || '').includes('json')) return false;
  return /DEPLOYMENT_(PAUSED|DISABLED)/.test(await res.clone().text().catch(() => ''));
}

/** The same request to the site's copy, or null when the copy cannot answer it. */
async function fromCopy(request) {
  const url = new URL(request.url);
  const headers = {};
  for (const name of ['authorization', 'content-type', 'range', 'x-telemetry-client', 'x-telemetry-token']) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  try {
    const res = await fetch(COPY + url.pathname + url.search, {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      credentials: 'omit',
      cache: request.mode === 'navigate' ? 'no-store' : 'default',
      signal: request.signal,
    });
    // Without the site's copy that server answers pages with a short note of its own.
    if (request.mode === 'navigate' && !(await res.clone().text()).includes('id="root"')) return null;
    // Rebuilt, so the page keeps the site's own address.
    const body = [204, 205, 304].includes(res.status) ? null : res.body;
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  } catch (err) {
    if (request.signal.aborted) throw err;
    return null;
  }
}

/** The site as usual; its copy only once the host says the site is paused. */
async function siteFetch(request) {
  if (pausedUntil > Date.now()) {
    const copy = await fromCopy(request.clone());
    if (copy) return copy;
  }
  // Kept because a request that was sent cannot be sent again.
  const spare = request.clone();
  const res = await fetch(request);
  if (!(await isPaused(res))) {
    pausedUntil = 0;
    return res;
  }
  const copy = await fromCopy(spare);
  if (!copy) return res;
  pausedUntil = Date.now() + PAUSED_MS;
  return copy;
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
  const res = await siteFetch(new Request(STREAM, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: ticket, google: true }),
    signal: AbortSignal.timeout(HEADERS_WAIT_MS),
  }));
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
  const res = await siteFetch(new Request(`${STREAM}?token=${encodeURIComponent(ticket)}`, {
    headers: { Range: request.headers.get('range') || 'bytes=0-' },
    signal: request.signal,
  }));
  // Rebuilt, so it carries no address of its own: the browser stops a video whose address changes midway.
  return new Response(res.body, { status: res.status, headers: res.headers });
}
