import type { VercelRequest, VercelResponse } from '@vercel/node';
import { tellOwner } from './_ownerMail.js';
import { daily, finishFirstCopy, returnToFirestore, siteCopy, trip } from './_siteDatabase.js';

export const config = { maxDuration: 60 };

/**
 * Open to every page, because a visitor may meet the used-up limit before signing in. It takes no
 * data: each action checks the real state itself, and the database limits how often it runs.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const action = String(req.query.action || '');
  try {
    const sb = siteCopy();
    if (action === 'trip' && req.method === 'POST') return res.status(200).json({ mode: await trip(sb) });
    if (action === 'return' && req.method === 'POST') return res.status(200).json({ mode: await returnToFirestore(sb, Date.now() + 40_000) });
    if (action === 'finish' && req.method === 'POST') return res.status(200).json({ mode: await finishFirstCopy(sb, Date.now() + 45_000) });
    if (action === 'compare' && req.method === 'GET') return res.status(200).json(await daily(sb, Date.now() + 45_000));
    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    console.error('[api/siteDatabase]', action, err);
    if (action === 'trip' || action === 'compare') await tellOwner('problem');
    return res.status(503).json({ error: 'Not available now' });
  }
}
