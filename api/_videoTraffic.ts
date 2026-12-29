/**
 * Every video byte sent by the site counts toward Vercel's free monthly allowance (10 GB), and going
 * over it can pause the whole site. Videos use the site up to a safe share of it, then the second server.
 */
import crypto from 'crypto';
import { getTelemetryDb } from './telemetry/_shared.js';

const RELAY_URL = process.env.VIDEO_RELAY_URL || 'https://mohamedkhaled0551-hpservices-backend.hf.space';
/** The rest of the allowance is left for everything else the site does. */
export const SITE_SHARE_BYTES = Number(process.env.VIDEO_SITE_SHARE_BYTES || 6e9);
const DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const TRAFFIC_REF = 'finalReview_cache/traffic';
const FRESH_MS = 60_000;
const KEY_FRESH_MS = 10 * 60_000;

const dayKey = (at: number): string => new Date(at).toISOString().slice(0, 10);

async function within<T>(work: Promise<T>, ms: number, otherwise: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), ms);
  });
  return Promise.race([work.catch(() => otherwise), limit]).finally(() => clearTimeout(timer));
}

/** Bytes sent in the last 30 days, from a map of day → bytes. */
export function recentBytes(days: Record<string, unknown> | null, now: number): number {
  const oldest = dayKey(now - (DAYS - 1) * DAY_MS);
  return Object.entries(days ?? {}).reduce((sum, [day, bytes]) => (day >= oldest ? sum + (Number(bytes) || 0) : sum), 0);
}

/** Never fails and never holds the video for long: a missed count is better than a stopped lecture. */
export async function countVideoBytes(bytes: number): Promise<void> {
  await within(
    (async () => {
      const { ServerValue } = await import('firebase-admin/database');
      await getTelemetryDb().ref(`${TRAFFIC_REF}/${dayKey(Date.now())}`).set(ServerValue.increment(bytes));
    })(),
    1500,
    undefined
  );
}

let share: { used: boolean; at: number } | null = null;

async function isSiteShareUsed(): Promise<boolean> {
  if (share && Date.now() - share.at < FRESH_MS) return share.used;
  const sent = await within(
    (async () => {
      const days = await getTelemetryDb().ref(TRAFFIC_REF).orderByKey().limitToLast(DAYS + 1).get();
      return recentBytes(days.val() as Record<string, unknown> | null, Date.now());
    })(),
    1500,
    null
  );
  // No answer: keep what was known last, and when nothing is known spare the site.
  share = { used: sent === null ? (share?.used ?? true) : sent >= SITE_SHARE_BYTES, at: Date.now() };
  return share.used;
}

let relayReadyUntil = 0;

async function isRelayReady(): Promise<boolean> {
  if (Date.now() < relayReadyUntil) return true;
  const ready = await within(
    fetch(`${RELAY_URL}/api/final-review-video/ready`, { signal: AbortSignal.timeout(2500) }).then((r) => r.ok),
    2600,
    false
  );
  if (ready) relayReadyUntil = Date.now() + 20_000;
  return ready;
}

/**
 * The second server's address for this video once the site's share is used, else null. Every way to a video
 * asks here, the backup ways too: the site sends one past its share only while the second server is down.
 */
export async function relayUrlFor(ticket: string): Promise<string | null> {
  const useRelay = (await isSiteShareUsed()) && (await isRelayReady());
  return useRelay ? `${RELAY_URL}/api/final-review-video?token=${encodeURIComponent(ticket)}` : null;
}

/** Where the player should take this video from. */
export const videoStreamUrl = async (ticket: string): Promise<string> =>
  (await relayUrlFor(ticket)) ?? `/api/finalReviewVideoStream?token=${encodeURIComponent(ticket)}`;

let relayKey: { pem: string; at: number } | null = null;

async function relayPublicKey(): Promise<string> {
  if (relayKey && Date.now() - relayKey.at < KEY_FRESH_MS) return relayKey.pem;
  const res = await fetch(`${RELAY_URL}/api/automation-crypto-public`, { signal: AbortSignal.timeout(5000) });
  const { publicKeySpkiPem } = (await res.json()) as { publicKeySpkiPem?: string };
  if (!publicKeySpkiPem) throw new Error('the second server has no key');
  relayKey = { pem: publicKeySpkiPem, at: Date.now() };
  return publicKeySpkiPem;
}

/** Encrypts for the second server only, in the format its `automationCrypto.js` already reads. */
export function encryptWithKey(publicKeyPem: string, payload: unknown) {
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const wrappedKey = crypto.publicEncrypt(
    { key: publicKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    aesKey
  );
  return { v: 1, wrappedKey: wrappedKey.toString('base64'), iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64') };
}

export const encryptForRelay = async (payload: unknown) => encryptWithKey(await relayPublicKey(), payload);
