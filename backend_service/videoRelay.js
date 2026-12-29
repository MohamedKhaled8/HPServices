/**
 * Plays the final review videos when the site's own free traffic is nearly used up.
 *
 * The student brings the same signed ticket the site gives for every play. The site checks it and
 * answers with the file's place, encrypted for this server only, so no password or link is kept here.
 * Any trouble answers with an error, and the player goes back to the site by itself.
 */
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const automationCrypto = require('./automationCrypto');
const { isSiteHere } = require('./siteServer');

const SITE_URL = process.env.VIDEO_SITE_URL || 'https://hpservice.vercel.app';
const MAX_PART_BYTES = 4 * 1024 * 1024;
// Keeps the automation on this server comfortable; above it the player uses the site.
const MAX_AT_ONCE = 120;
const MAX_KNOWN = 2000;

/** ticket → Promise of { driveFileId, driveToken, size, mimeType, usableUntil } */
const sources = new Map();
let active = 0;

class RelayError extends Error {
    constructor(status) {
        super(`relay ${status}`);
        this.status = status;
    }
}

/** The site's first address, then its copy on this server when the first is paused or did not make this ticket. */
async function askSite(ticket) {
    try {
        return await askSiteAt(SITE_URL, ticket);
    } catch (err) {
        if (!isSiteHere()) throw err;
        return askSiteAt(`http://127.0.0.1:${Number(process.env.PORT) || 3001}`, ticket);
    }
}

async function askSiteAt(address, ticket) {
    const res = await fetch(`${address}/api/finalReviewVideoStream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: ticket }),
        signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) throw new RelayError(res.status === 401 ? 401 : 502);
    return automationCrypto.decryptEnvelopeToPayload(await res.json()).payload;
}

async function sourceFor(ticket) {
    const known = sources.get(ticket);
    if (known) {
        const source = await known;
        if (source.usableUntil > Date.now()) return source;
    }
    // Requests that arrive together wait for the same answer.
    if (sources.get(ticket) === known) {
        const asked = askSite(ticket);
        sources.delete(ticket);
        sources.set(ticket, asked);
        asked.catch(() => sources.get(ticket) === asked && sources.delete(ticket));
        if (sources.size > MAX_KNOWN) sources.delete(sources.keys().next().value);
    }
    return sources.get(ticket);
}

/** The part of the file to send for a Range header, or null when it is outside the file. */
function partOf(range, size) {
    const m = /^bytes=(\d+)-(\d*)$/i.exec(range || '');
    const start = m ? Number(m[1]) : 0;
    if (start >= size) return null;
    const wanted = m && m[2] ? Number(m[2]) : size - 1;
    if (wanted < start) return null;
    return { start, end: Math.min(wanted, start + MAX_PART_BYTES - 1, size - 1) };
}

async function sendVideo(req, res) {
    const ticket = typeof req.query.token === 'string' ? req.query.token : '';
    if (!ticket || ticket.length > 2000) return res.status(401).end();
    if (active >= MAX_AT_ONCE) return res.status(503).end();

    active += 1;
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
        const { driveFileId, driveToken, size, mimeType } = await sourceFor(ticket);
        res.set({
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, no-store, max-age=0',
            'Content-Disposition': 'inline',
            'Content-Type': mimeType,
            'X-Content-Type-Options': 'nosniff'
        });
        if (req.method === 'HEAD') return res.set('Content-Length', String(size)).status(200).end();

        const part = partOf(req.headers.range, size);
        if (!part) return res.set('Content-Range', `bytes */${size}`).status(416).end();

        const slow = setTimeout(() => gone.abort(), 15_000);
        const file = await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
            {
                headers: { Authorization: `Bearer ${driveToken}`, Range: `bytes=${part.start}-${part.end}` },
                signal: gone.signal
            }
        ).finally(() => clearTimeout(slow));
        if (file.status !== 206 && !(file.status === 200 && part.start === 0 && part.end === size - 1)) {
            await file.body?.cancel();
            throw new RelayError(502);
        }
        res.status(206).set({
            'Content-Length': String(part.end - part.start + 1),
            'Content-Range': `bytes ${part.start}-${part.end}/${size}`
        });
        await pipeline(Readable.fromWeb(file.body), res);
    } catch (err) {
        if (!res.headersSent && !res.destroyed) res.removeHeader('Content-Type');
        if (!res.headersSent && !res.destroyed) res.status(err instanceof RelayError ? err.status : 502).end();
        else res.destroy();
        // A student who closed the video is not a problem worth a log line.
        if (!(err instanceof RelayError) && !gone.signal.aborted) console.warn('[videoRelay]', err.message);
    } finally {
        active -= 1;
    }
}

function registerVideoRelay(app) {
    app.get('/api/final-review-video/ready', (_req, res) =>
        res.status(automationCrypto.isEnabled() && active < MAX_AT_ONCE ? 200 : 503).json({ playing: active })
    );
    app.get('/api/final-review-video', sendVideo);
}

module.exports = { registerVideoRelay, partOf };
