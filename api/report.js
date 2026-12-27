import { createHash, createHmac } from 'node:crypto';
import { neon } from '@neondatabase/serverless';

const CAIRO_TZ = 'Africa/Cairo';
const REPORTS_PER_IP_DAY = 20;

function getCairoDay() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CAIRO_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function getClientIp(req) {
  const xff = req.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return String(req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'unknown').trim();
}

function hashIp(ip) {
  const seed = process.env.RATE_LIMIT_SECRET || process.env.DATABASE_URL || 'bsmaga-zone';
  const pepper = createHash('sha256').update(`bz-rep-v1:${seed}`).digest();
  return `rep:${createHmac('sha256', pepper).update(ip).digest('hex').slice(0, 32)}`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) return res.status(503).json({ error: 'الخدمة غير متاحة حالياً.' });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }
  }

  const sql = neon(dbUrl);
  const kind = String(body?.kind || 'report');

  try {
    // Lightweight anonymous study event tracking (optional)
    if (kind === 'event') {
      const eventType = body?.eventType === 'exam_finish' ? 'exam_finish' : 'answer';
      const examSlug = String(body?.examSlug || '').trim().slice(0, 120) || null;
      const subjectSlug = String(body?.subjectSlug || '').trim().slice(0, 80) || null;
      const qId = Number.isFinite(Number(body?.questionId)) ? Number(body.questionId) : null;
      const qText = String(body?.questionText || '').trim().slice(0, 260) || null;
      const isCorrect = typeof body?.isCorrect === 'boolean' ? body.isCorrect : null;
      await sql`
        INSERT INTO study_events (event_type, subject_slug, exam_slug, question_external_id, question_text, is_correct)
        VALUES (${eventType}, ${subjectSlug}, ${examSlug}, ${qId}, ${qText}, ${isCorrect})
      `;
      return res.status(200).json({ ok: true });
    }

    // Question error report submitted by a student
    const note = String(body?.note || '').trim().slice(0, 600);
    if (note.length < 3) {
      return res.status(400).json({ error: 'اكتب وصفاً مختصراً للملاحظة أو الخطأ.' });
    }

    const bucket = hashIp(getClientIp(req));
    const dayKey = getCairoDay();
    const limitRows = await sql`
      INSERT INTO ai_rate_limits (bucket_key, day_key, request_count, updated_at)
      VALUES (${bucket}, ${dayKey}, 1, now())
      ON CONFLICT (bucket_key, day_key) DO UPDATE SET
        request_count = ai_rate_limits.request_count + 1,
        updated_at = now()
      WHERE ai_rate_limits.request_count < ${REPORTS_PER_IP_DAY}
      RETURNING request_count
    `;
    if (!limitRows.length) {
      return res.status(429).json({ error: 'تم إرسال عدد كافٍ من البلاغات اليوم، شكراً لمساعدتك!' });
    }

    const examSlug = String(body?.examSlug || '').trim().slice(0, 120) || null;
    const qId = Number.isFinite(Number(body?.questionId)) ? Number(body.questionId) : null;
    const qText = String(body?.questionText || '').trim().slice(0, 350) || null;

    await sql`
      INSERT INTO question_reports (exam_slug, question_external_id, question_text, note)
      VALUES (${examSlug}, ${qId}, ${qText}, ${note})
    `;

    return res.status(200).json({ ok: true, message: 'شكراً لك! تم استلام بلاغك لمراجعته فوراً.' });
  } catch (err) {
    console.error('report error:', err?.message || err);
    return res.status(500).json({ error: 'تعذر حفظ البلاغ حالياً.' });
  }
}
