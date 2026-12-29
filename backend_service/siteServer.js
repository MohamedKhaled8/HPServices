/**
 * A free second address for the whole site, for the days its first host is paused.
 *
 * Serves the built site and its own server functions from SITE_DIR (made in the Dockerfile). Without
 * that folder, or without the settings below, nothing here is turned on and this server stays as it was.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const express = require('express');

const SITE_DIR = process.env.SITE_DIR || '/site/dist';
// `/api/telemetry` is left to this server's own telemetryEngine.
const FUNCTIONS = [
    'exams',
    'finalReviewVideoAccess',
    'finalReviewVideoStream',
    'getDriveToken',
    'siteDatabase',
    'updateUserPassword'
];

/** Names of the missing settings, never their values. */
function missingSettings(env = process.env) {
    const has = (...names) => names.some((name) => String(env[name] || '').trim());
    const missing = [];
    if (!has('FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_SERVICE_ACCOUNT_JSON') && !(has('FIREBASE_CLIENT_EMAIL') && has('FIREBASE_PRIVATE_KEY')))
        missing.push('FIREBASE_SERVICE_ACCOUNT');
    if (!has('SUPABASE_URL', 'VITE_SUPABASE_URL')) missing.push('SUPABASE_URL');
    if (!has('SUPABASE_SERVICE_ROLE_KEY')) missing.push('SUPABASE_SERVICE_ROLE_KEY');
    for (const name of ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN'])
        if (!has(`GOOGLE_DRIVE_${name}`, `VITE_GOOGLE_DRIVE_${name}`)) missing.push(`VITE_GOOGLE_DRIVE_${name}`);
    return missing;
}

const isBuilt = () => fs.existsSync(path.join(SITE_DIR, 'index.html'));
const isSiteHere = () => isBuilt() && missingSettings().length === 0;

function prepareSettings() {
    const env = process.env;
    if (!env.FIREBASE_SERVICE_ACCOUNT && env.FIREBASE_SERVICE_ACCOUNT_JSON) env.FIREBASE_SERVICE_ACCOUNT = env.FIREBASE_SERVICE_ACCOUNT_JSON;
    // Video tickets are signed with this. Without it the code would fall back to a word anyone can read in the repository.
    if (!env.TELEMETRY_HMAC_SECRET)
        env.TELEMETRY_HMAC_SECRET = crypto
            .createHash('sha256')
            .update(`hp-site:${env.FIREBASE_SERVICE_ACCOUNT || env.FIREBASE_PRIVATE_KEY}`)
            .digest('hex');
}

function registerSite(app) {
    app.get('/api/site-ready', (_req, res) => {
        const missing = missingSettings();
        res.status(isSiteHere() ? 200 : 503).json({ built: isBuilt(), missing });
    });
    if (!isSiteHere()) return;
    prepareSettings();

    for (const name of FUNCTIONS) {
        let loaded;
        app.all(`/api/${name}`, async (req, res) => {
            try {
                loaded ??= import(pathToFileURL(path.join(SITE_DIR, 'api', `${name}.js`)).href);
                await (await loaded).default(req, res);
            } catch (err) {
                loaded = undefined;
                console.error(`[site] ${name}:`, err.message);
                if (!res.headersSent) res.status(500).json({ error: 'تعذر تنفيذ الطلب الآن. حاول مرة أخرى.' });
            }
        });
    }

    const page = (_req, res) => {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.sendFile('index.html', { root: SITE_DIR });
    };
    app.get('/', page);
    app.use('/assets', express.static(path.join(SITE_DIR, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use((req, res, next) => (/^\/api(\/|$)/i.test(req.path) ? next() : files(req, res, next)));
    const files = express.static(SITE_DIR, { index: false, maxAge: '1h' });
    // Any page address of the site, but not a missing file.
    app.use((req, res, next) => {
        const isPage = req.method === 'GET' && !/^\/api(\/|$)/i.test(req.path) && !path.extname(req.path);
        return isPage ? page(req, res) : next();
    });
    console.log('🌐 The site is also served from here.');
}

module.exports = { registerSite, isSiteHere, missingSettings };
