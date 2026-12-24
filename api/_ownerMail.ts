/** Mail to the site's owner, from their own Gmail to itself. Does nothing until both settings exist. */
import { createTransport } from 'nodemailer';

const MAIL = {
  onCopy: {
    subject: 'HP Services: الموقع اشتغل على النسخة الاحتياطية',
    text:
      'الحد اليومي لقاعدة بيانات Firebase خلص، والموقع اتحوّل لوحده على النسخة الاحتياطية (Supabase).\n\n' +
      'الموقع شغال والطلبات بتتسجل، ومش مطلوب منك حاجة. هيرجع لوحده بعد ما الحد يتجدد حوالي الساعة 10 الصبح، وهيوصلك إيميل.',
  },
  back: {
    subject: 'HP Services: الموقع رجع لقاعدة البيانات الأساسية',
    text: 'الحد اليومي اتجدد، والموقع رجع على Firebase، وكل اللي اتسجل على النسخة الاحتياطية اتنقل.',
  },
  problem: {
    subject: 'HP Services: محتاج تبص على الموقع',
    text: 'التحويل بين قاعدة البيانات والنسخة الاحتياطية ما كملش، وممكن بعض الخدمات تكون واقفة. راجع سجل الأخطاء في Vercel (api/siteDatabase).',
  },
};

const PROBLEM_EVERY_MS = 60 * 60_000;
let lastProblem = -Infinity;

/** Never throws: a mail that fails must not stop the site from moving. */
export async function tellOwner(what: keyof typeof MAIL): Promise<boolean> {
  const user = process.env.GMAIL_USER?.trim();
  // Google shows the app password in four groups; the spaces are not part of it.
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, '');
  if (!user || !pass) return false;
  if (what === 'problem') {
    if (Date.now() - lastProblem < PROBLEM_EVERY_MS) return false;
    lastProblem = Date.now();
  }
  try {
    const timeouts = { connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 5000 };
    await createTransport({ service: 'gmail', auth: { user, pass }, ...timeouts }).sendMail({ from: user, to: user, ...MAIL[what] });
    return true;
  } catch (err) {
    console.error('[ownerMail] not sent:', (err as { code?: string }).code ?? 'unknown error');
    return false;
  }
}
