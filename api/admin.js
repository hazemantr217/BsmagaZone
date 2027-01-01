import { createHash, createHmac, createSign, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';

const SESSION_COOKIE = 'bz_admin';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const SESSION_TTL_REMEMBER_SEC = 30 * 24 * 60 * 60;
const CAIRO_TZ = 'Africa/Cairo';
const LOGIN_MAX_PER_DAY = 12;

function getCairoDay(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CAIRO_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
}

function getLast7CairoDays() {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    days.push(getCairoDay(new Date(Date.now() - i * 86400000)));
  }
  return days;
}

function safeEqualStr(a, b) {
  const ha = createHash('sha256').update(String(a || '')).digest();
  const hb = createHash('sha256').update(String(b || '')).digest();
  return timingSafeEqual(ha, hb);
}

function getSessionSecret() {
  const seed = process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || process.env.DATABASE_URL || '';
  return createHash('sha256').update(`bz-admin-v2:${seed}`).digest();
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function hashPasswordScrypt(password, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : randomBytes(16);
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return { saltHex: salt.toString('hex'), hashHex: hash };
}

function verifyScrypt(password, saltHex, expectedHex) {
  if (!saltHex || !expectedHex) return false;
  try {
    const derived = scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

async function loadAdminAuth(sql) {
  try {
    const rows = await sql`SELECT setting_value FROM site_settings WHERE setting_key = 'admin_auth' LIMIT 1`;
    const v = rows?.[0]?.setting_value;
    if (v && v.username && v.password_hash && v.salt) {
      return {
        source: 'db',
        username: String(v.username).toLowerCase(),
        salt: String(v.salt),
        passwordHash: String(v.password_hash),
        version: String(v.version || '1')
      };
    }
  } catch {}

  if (process.env.ADMIN_PASSWORD) {
    return {
      source: 'env',
      username: String(process.env.ADMIN_USERNAME || '').trim().toLowerCase(),
      password: String(process.env.ADMIN_PASSWORD),
      version: 'env-1'
    };
  }
  return null;
}

function createSessionToken(version = 'env-1', ttlSec = SESSION_TTL_SEC) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `admin.${exp}.${version}`;
  const sig = createHmac('sha256', getSessionSecret()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifySession(req, expectedVersion) {
  const token = parseCookies(req.headers?.cookie)[SESSION_COOKIE] || '';
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'admin' || !/^\d+$/.test(parts[1])) return false;
  const exp = Number(parts[1]);
  if (exp < Math.floor(Date.now() / 1000)) return false;
  if (expectedVersion && !safeEqualStr(parts[2], expectedVersion)) return false;
  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const expected = createHmac('sha256', getSessionSecret()).update(payload).digest('hex');
  return safeEqualStr(parts[3], expected);
}

function verifyCredentials(auth, usernameInput, passwordInput) {
  if (!auth) return false;
  const userNorm = String(usernameInput || '').trim().toLowerCase();
  if (auth.username && !safeEqualStr(userNorm, auth.username)) return false;
  if (auth.source === 'db') {
    return verifyScrypt(passwordInput, auth.salt, auth.passwordHash);
  }
  return safeEqualStr(String(passwordInput || ''), auth.password);
}

function setSessionCookie(req, res, token, maxAge = SESSION_TTL_SEC) {
  const isHttps = req.headers?.['x-forwarded-proto'] === 'https' || process.env.VERCEL === '1';
  const attrs = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/api',
    'HttpOnly',
    'SameSite=Lax',
    ...(typeof maxAge === 'number' ? [`Max-Age=${maxAge}`] : []),
    ...(isHttps ? ['Secure'] : [])
  ].join('; ');
  res.setHeader('Set-Cookie', attrs);
}

function checkSameOrigin(req) {
  const origin = req.headers?.origin;
  if (!origin) return true;
  const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').toLowerCase();
  if (!host) return true;
  try {
    return new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function getClientIp(req) {
  const xff = req.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return String(req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'unknown').trim();
}

function sanitizeUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return null;
  if (/^(javascript|data|vbscript):/i.test(raw)) return null;
  return raw.slice(0, 300);
}

function slugify(input, fallback = 'item') {
  const clean = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean || `${fallback}-${Date.now().toString(36).slice(-5)}`;
}

async function parseJsonBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') return JSON.parse(req.body);
  return req.body;
}

function sendDbError(res, action, err) {
  const code = err?.code || err?.sourceError?.code;
  const msg = String(err?.message || err);
  console.error('admin api error:', action, code || '', msg);

  if (code === '23505') {
    if (msg.includes('slug')) {
      return res.status(409).json({ error: 'المعرّف (Slug) مستخدم بالفعل — اختر اسماً أو معرّفاً مختلفاً.' });
    }
    if (msg.includes('exam_number')) {
      return res.status(409).json({ error: 'رقم الامتحان مستخدم بالفعل في هذه المادة — اختر رقماً آخر.' });
    }
    return res.status(409).json({ error: 'هذا السجل موجود بالفعل (تعارض في البيانات المكررة).' });
  }
  if (code === '23503') {
    return res.status(400).json({ error: 'العنصر المرتبط (الترم/المادة/الامتحان) غير موجود.' });
  }
  if (code === '22P02') {
    return res.status(400).json({ error: 'صيغة البيانات المدخلة غير صالحة.' });
  }
  return res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم، حاول مرة أخرى.' });
}

function requirePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (req.method === 'POST' && !checkSameOrigin(req)) {
    return res.status(403).json({ error: 'طلب غير مصرح به (مصدر مختلف).' });
  }

  let body = {};
  if (req.method === 'POST') {
    try {
      body = await parseJsonBody(req);
    } catch {
      return res.status(400).json({ error: 'بيانات JSON غير صالحة.' });
    }
  }

  const action = String(req.query?.action || body?.action || '').trim();
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    return res.status(503).json({ error: 'قاعدة البيانات غير متصلة.' });
  }
  const sql = neon(dbUrl);
  const auth = await loadAdminAuth(sql);
  const configured = Boolean(auth);

  if (action === 'me') {
    const isAuth = configured && verifySession(req, auth.version);
    return res.status(200).json({
      configured,
      authenticated: isAuth,
      requireUsername: Boolean(auth?.username),
      ...(isAuth ? { username: auth.username, usingInitialEnv: auth.source === 'env' } : {})
    });
  }

  if (action === 'logout' && req.method === 'POST') {
    setSessionCookie(req, res, '', 0);
    return res.status(200).json({ ok: true });
  }

  if (action === 'login' && req.method === 'POST') {
    if (!configured) {
      return res.status(503).json({
        error: 'لم يتم إعداد بيانات دخول المدير في متغيرات البيئة على Vercel بعد.'
      });
    }

    const ipHash = createHash('sha256').update(`adm:${getClientIp(req)}`).digest('hex').slice(0, 24);
    const dayKey = getCairoDay();
    try {
      const rl = await sql`
        INSERT INTO ai_rate_limits (bucket_key, day_key, request_count, updated_at)
        VALUES (${`adm:${ipHash}`}, ${dayKey}, 1, now())
        ON CONFLICT (bucket_key, day_key) DO UPDATE SET
          request_count = ai_rate_limits.request_count + 1,
          updated_at = now()
        WHERE ai_rate_limits.request_count < ${LOGIN_MAX_PER_DAY}
        RETURNING request_count
      `;
      if (!rl.length) {
        return res.status(429).json({ error: 'محاولات تسجيل دخول كثيرة اليوم، حاول غداً.' });
      }
    } catch {}

    const username = String(body?.username || '').trim().toLowerCase();
    const password = String(body?.password || '');
    if (!verifyCredentials(auth, username, password)) {
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة.' });
    }

    const remember = body?.remember !== false;
    const ttlSec = remember ? SESSION_TTL_REMEMBER_SEC : SESSION_TTL_SEC;
    await sql`DELETE FROM ai_rate_limits WHERE bucket_key = ${`adm:${ipHash}`} AND day_key = ${dayKey}`.catch(() => {});
    setSessionCookie(req, res, createSessionToken(auth.version, ttlSec), remember ? ttlSec : null);
    return res.status(200).json({ ok: true, authenticated: true, username: auth.username, usingInitialEnv: auth.source === 'env', remember });
  }

  if (!configured) {
    return res.status(503).json({ error: 'بيانات المدير غير مُعدة في Vercel.' });
  }
  if (!verifySession(req, auth.version)) {
    return res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول.' });
  }

  try {
    // 0. CHANGE CREDENTIALS
    if (action === 'change_credentials' && req.method === 'POST') {
      const currentPassword = String(body?.current_password || '');
      const newUsername = String(body?.new_username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
      const newPassword = String(body?.new_password || '');
      if (!verifyCredentials(auth, auth.username, currentPassword)) {
        return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة.' });
      }
      if (newUsername.length < 3 || newUsername.length > 40) {
        return res.status(400).json({ error: 'اسم المستخدم يجب أن يكون من 3 إلى 40 حرفاً إنجليزياً صغيراً أو أرقاماً.' });
      }
      if (newPassword.length < 8) {
        return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن لا تقل عن 8 أحرف أو أرقام.' });
      }
      const { saltHex, hashHex } = hashPasswordScrypt(newPassword);
      const version = String(Date.now());
      const stored = { username: newUsername, salt: saltHex, password_hash: hashHex, version };
      await sql`
        INSERT INTO site_settings (setting_key, setting_value, updated_at)
        VALUES ('admin_auth', ${JSON.stringify(stored)}::jsonb, now())
        ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()
      `;
      setSessionCookie(req, res, createSessionToken(version, SESSION_TTL_REMEMBER_SEC), SESSION_TTL_REMEMBER_SEC);
      return res.status(200).json({ ok: true, username: newUsername, usingInitialEnv: false });
    }

    // 1. OVERVIEW
    if (action === 'overview' && req.method === 'GET') {
      const dayKey = getCairoDay();
      const [countsRows, aiTodayRows, ai7Rows, usersTodayRows, topExamsRows, missedRows, settingsRows] = await Promise.all([
        sql`
          SELECT
            (SELECT COUNT(*)::int FROM academic_terms) AS terms,
            (SELECT COUNT(*)::int FROM subjects) AS subjects,
            (SELECT COUNT(*)::int FROM exams) AS exams,
            (SELECT COUNT(*)::int FROM questions) AS questions,
            (SELECT COUNT(*)::int FROM flashcards) AS flashcards,
            (SELECT COUNT(*)::int FROM question_reports WHERE status = 'open') AS open_reports
        `,
        sql`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE provider = 'gemini')::int AS gemini,
            COUNT(*) FILTER (WHERE provider = 'rubric')::int AS rubric,
            ROUND(AVG(score)::numeric, 1) AS avg_score
          FROM essay_evaluations
          WHERE created_at >= (now() - interval '24 hours')
        `,
        sql`
          SELECT to_char(created_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') AS day,
                 COUNT(*)::int AS total,
                 COUNT(*) FILTER (WHERE provider = 'gemini')::int AS gemini
          FROM essay_evaluations
          WHERE created_at >= (now() - interval '7 days')
          GROUP BY 1
          ORDER BY 1 ASC
        `,
        sql`
          SELECT
            COUNT(*) FILTER (WHERE bucket_key LIKE 'u:%')::int AS active_users,
            COALESCE((SELECT request_count FROM ai_rate_limits WHERE bucket_key = 'global:all' AND day_key = ${dayKey}), 0)::int AS global_used
          FROM ai_rate_limits
          WHERE day_key = ${dayKey}
        `,
        sql`
          SELECT COALESCE(exam_slug, 'غير محدد') AS exam_slug, COUNT(*)::int AS eval_count, ROUND(AVG(score)::numeric, 1) AS avg_score
          FROM essay_evaluations
          GROUP BY 1
          ORDER BY eval_count DESC
          LIMIT 6
        `,
        sql`
          SELECT exam_slug, question_external_id, MAX(question_text) AS question_text,
                 COUNT(*) FILTER (WHERE is_correct = false)::int AS wrong_count,
                 COUNT(*)::int AS total_count
          FROM study_events
          WHERE event_type = 'answer' AND question_text IS NOT NULL
          GROUP BY exam_slug, question_external_id
          HAVING COUNT(*) FILTER (WHERE is_correct = false) > 0
          ORDER BY wrong_count DESC
          LIMIT 8
        `.catch(() => []),
        sql`SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN ('ai_config', 'announcement', 'welcome_popup')`.catch(() => [])
      ]);

      // Pad last 7 Cairo calendar days with zeros for a clean balanced chart
      const dayMap = new Map(ai7Rows.map((r) => [r.day, { day: r.day, total: Number(r.total) || 0, gemini: Number(r.gemini) || 0 }]));
      const ai7Days = getLast7CairoDays().map((d) => dayMap.get(d) || { day: d, total: 0, gemini: 0 });

      const settings = {
        ai_config: { enabled: true, user_daily_limit: 15, global_daily_limit: 500 },
        announcement: { enabled: false, text: '', type: 'info' },
        welcome_popup: { enabled: false, title: '', body: '', button_text: 'حسناً', show_once: true, confetti: false, version: '1' }
      };
      for (const r of settingsRows) settings[r.setting_key] = r.setting_value;

      return res.status(200).json({
        counts: countsRows[0],
        aiToday: aiTodayRows[0],
        ai7Days,
        rateToday: usersTodayRows[0] || { active_users: 0, global_used: 0 },
        topExams: topExamsRows,
        mostMissed: missedRows,
        settings
      });
    }

    // 2. TERMS
    if (action === 'terms' && req.method === 'GET') {
      const terms = await sql`
        SELECT t.*, COUNT(s.id)::int AS subject_count
        FROM academic_terms t
        LEFT JOIN subjects s ON s.term_id = t.id
        GROUP BY t.id
        ORDER BY t.sort_order ASC, t.year_number DESC, t.term_number DESC
      `;
      return res.status(200).json({ terms });
    }

    if (action === 'save_term' && req.method === 'POST') {
      const hasId = body?.id !== undefined && body?.id !== null && String(body.id).trim() !== '';
      const id = hasId ? requirePositiveInt(body.id) : null;
      if (hasId && !id) return res.status(400).json({ error: 'معرف الترم غير صالح.' });
      const slug = slugify(body?.slug || `y${body?.year_number || 4}-t${body?.term_number || 1}`, 'term');
      const yearNum = Math.max(1, Math.min(8, Number(body?.year_number) || 4));
      const termNum = Math.max(1, Math.min(3, Number(body?.term_number) || 1));
      const title = String(body?.title_ar || '').trim().slice(0, 120);
      const shortLabel = String(body?.short_label_ar || title).trim().slice(0, 60);
      const isArchived = Boolean(body?.is_archived);
      const isDefault = Boolean(body?.is_default);
      const sortOrder = Number.isFinite(Number(body?.sort_order)) ? Number(body.sort_order) : 10;
      if (!title) return res.status(400).json({ error: 'اسم الترم مطلوب.' });

      if (isDefault) await sql`UPDATE academic_terms SET is_default = false`;

      if (id) {
        const rows = await sql`
          UPDATE academic_terms
          SET slug = ${slug}, year_number = ${yearNum}, term_number = ${termNum},
              title_ar = ${title}, short_label_ar = ${shortLabel},
              is_archived = ${isArchived}, is_default = ${isDefault}, sort_order = ${sortOrder}
          WHERE id = ${id}
          RETURNING *
        `;
        if (!rows.length) return res.status(404).json({ error: 'الترم غير موجود.' });
        return res.status(200).json({ term: rows[0] });
      }
      const rows = await sql`
        INSERT INTO academic_terms (slug, year_number, term_number, title_ar, short_label_ar, is_archived, is_default, sort_order)
        VALUES (${slug}, ${yearNum}, ${termNum}, ${title}, ${shortLabel}, ${isArchived}, ${isDefault}, ${sortOrder})
        RETURNING *
      `;
      return res.status(200).json({ term: rows[0] });
    }

    if (action === 'toggle_archive_term' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      if (!id) return res.status(400).json({ error: 'معرف الترم غير صالح.' });
      const rows = await sql`
        UPDATE academic_terms SET is_archived = NOT is_archived WHERE id = ${id} RETURNING *
      `;
      if (!rows.length) return res.status(404).json({ error: 'الترم غير موجود.' });
      return res.status(200).json({ term: rows[0] });
    }

    if (action === 'delete_term' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      if (!id) return res.status(400).json({ error: 'معرف الترم غير صالح.' });
      const subCount = await sql`SELECT COUNT(*)::int AS c FROM subjects WHERE term_id = ${id}`;
      if ((subCount[0]?.c || 0) > 0) {
        return res.status(400).json({ error: 'لا يمكن حذف ترم يحتوي على مواد — احذف أو انقل المواد أولاً.' });
      }
      const rows = await sql`DELETE FROM academic_terms WHERE id = ${id} RETURNING id`;
      if (!rows.length) return res.status(404).json({ error: 'الترم غير موجود.' });
      return res.status(200).json({ ok: true });
    }

    // 3. SUBJECTS (FIXED: t.sort_order included in GROUP BY!)
    if (action === 'subjects' && req.method === 'GET') {
      const hasTermId = req.query?.termId !== undefined && req.query?.termId !== null && String(req.query.termId).trim() !== '';
      const termId = hasTermId ? requirePositiveInt(req.query.termId) : null;
      if (hasTermId && !termId) return res.status(400).json({ error: 'معرف الترم غير صالح.' });
      const subjects = termId
        ? await sql`
            SELECT s.*, t.title_ar AS term_title_ar, t.slug AS term_slug, t.sort_order AS term_sort_order,
                   COUNT(DISTINCT e.id)::int AS exam_count,
                   COUNT(DISTINCT f.id)::int AS flashcard_count
            FROM subjects s
            JOIN academic_terms t ON t.id = s.term_id
            LEFT JOIN exams e ON e.subject_id = s.id
            LEFT JOIN flashcards f ON f.subject_id = s.id
            WHERE s.term_id = ${termId}
            GROUP BY s.id, t.title_ar, t.slug, t.sort_order
            ORDER BY s.sort_order ASC, s.id ASC
          `
        : await sql`
            SELECT s.*, t.title_ar AS term_title_ar, t.slug AS term_slug, t.sort_order AS term_sort_order,
                   COUNT(DISTINCT e.id)::int AS exam_count,
                   COUNT(DISTINCT f.id)::int AS flashcard_count
            FROM subjects s
            JOIN academic_terms t ON t.id = s.term_id
            LEFT JOIN exams e ON e.subject_id = s.id
            LEFT JOIN flashcards f ON f.subject_id = s.id
            GROUP BY s.id, t.title_ar, t.slug, t.sort_order
            ORDER BY t.sort_order ASC, s.sort_order ASC, s.id ASC
          `;
      return res.status(200).json({ subjects });
    }

    if (action === 'save_subject' && req.method === 'POST') {
      const hasId = body?.id !== undefined && body?.id !== null && String(body.id).trim() !== '';
      const id = hasId ? requirePositiveInt(body.id) : null;
      if (hasId && !id) return res.status(400).json({ error: 'معرف المادة غير صالح.' });
      const termId = requirePositiveInt(body?.term_id);
      const title = String(body?.title_ar || '').trim().slice(0, 140);
      const slug = slugify(body?.slug || title, 'subject');
      const iconClass = String(body?.icon_class || 'fas fa-book').replace(/[^a-zA-Z0-9\s-]/g, '').slice(0, 60) || 'fas fa-book';
      const themeClass = ['theme-gold', 'theme-orange', 'theme-blue', 'theme-purple', 'theme-green', 'theme-teal'].includes(body?.theme_class)
        ? body.theme_class
        : 'theme-orange';
      const hubUrl = sanitizeUrl(body?.hub_url);
      const capsuleUrl = sanitizeUrl(body?.capsule_url);
      const summary = String(body?.exam_summary_ar || '').trim().slice(0, 80) || null;
      const examDateLabel = String(body?.exam_date_label || '').trim().slice(0, 80) || null;
      const isComingSoon = Boolean(body?.is_coming_soon);
      const sortOrder = Number.isFinite(Number(body?.sort_order)) ? Number(body.sort_order) : 1;

      if (!title || !termId) {
        return res.status(400).json({ error: 'اختر الترم واكتب اسم المادة.' });
      }

      if (id) {
        const rows = await sql`
          UPDATE subjects
          SET term_id = ${termId}, slug = ${slug}, title_ar = ${title}, icon_class = ${iconClass},
              theme_class = ${themeClass}, hub_url = ${hubUrl}, capsule_url = ${capsuleUrl},
              exam_summary_ar = ${summary}, exam_date_label = ${examDateLabel},
              is_coming_soon = ${isComingSoon}, sort_order = ${sortOrder}
          WHERE id = ${id}
          RETURNING *
        `;
        if (!rows.length) return res.status(404).json({ error: 'المادة غير موجودة.' });
        return res.status(200).json({ subject: rows[0] });
      }
      const rows = await sql`
        INSERT INTO subjects (term_id, slug, title_ar, icon_class, theme_class, hub_url, capsule_url, exam_summary_ar, exam_date_label, is_coming_soon, sort_order)
        VALUES (${termId}, ${slug}, ${title}, ${iconClass}, ${themeClass}, ${hubUrl}, ${capsuleUrl}, ${summary}, ${examDateLabel}, ${isComingSoon}, ${sortOrder})
        RETURNING *
      `;
      return res.status(200).json({ subject: rows[0] });
    }

    if (action === 'delete_subject' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      if (!id) return res.status(400).json({ error: 'معرف المادة غير صالح.' });
      const rows = await sql`DELETE FROM subjects WHERE id = ${id} RETURNING id`;
      if (!rows.length) return res.status(404).json({ error: 'المادة غير موجودة.' });
      return res.status(200).json({ ok: true });
    }

    // 4. EXAMS
    if (action === 'exams' && req.method === 'GET') {
      const subjectId = requirePositiveInt(req.query?.subjectId);
      if (!subjectId) return res.status(400).json({ error: 'معرف المادة مطلوب.' });
      const exams = await sql`
        SELECT e.*, COUNT(q.id)::int AS question_count,
               COUNT(*) FILTER (WHERE q.question_type = 'tf')::int AS tf_count,
               COUNT(*) FILTER (WHERE q.question_type = 'mcq')::int AS mcq_count,
               COUNT(*) FILTER (WHERE q.question_type = 'essay')::int AS essay_count
        FROM exams e
        LEFT JOIN questions q ON q.exam_id = e.id
        WHERE e.subject_id = ${subjectId}
        GROUP BY e.id
        ORDER BY e.exam_number ASC, e.id ASC
      `;
      return res.status(200).json({ exams });
    }

    if (action === 'save_exam' && req.method === 'POST') {
      const hasId = body?.id !== undefined && body?.id !== null && String(body.id).trim() !== '';
      const id = hasId ? requirePositiveInt(body.id) : null;
      if (hasId && !id) return res.status(400).json({ error: 'معرف الامتحان غير صالح.' });
      const subjectId = requirePositiveInt(body?.subject_id);
      const examNumber = Math.max(1, Number(body?.exam_number) || 1);
      const title = String(body?.title_ar || `الامتحان ${examNumber}`).trim().slice(0, 120);
      const durationSec = Math.max(300, Math.min(21600, Number(body?.duration_seconds) || 7200));
      const isPublished = body?.is_published !== false;
      const hasUrlField = Object.prototype.hasOwnProperty.call(body || {}, 'exam_url');
      const examUrlInput = sanitizeUrl(body?.exam_url);

      if (id) {
        // Preserve existing exam_url unless explicitly provided
        const rows = hasUrlField && body.exam_url !== ''
          ? await sql`
              UPDATE exams
              SET exam_number = ${examNumber}, title_ar = ${title}, exam_url = ${examUrlInput || `exam.html?examId=${id}`},
                  duration_seconds = ${durationSec}, is_published = ${isPublished}
              WHERE id = ${id}
              RETURNING *
            `
          : await sql`
              UPDATE exams
              SET exam_number = ${examNumber}, title_ar = ${title},
                  duration_seconds = ${durationSec}, is_published = ${isPublished}
              WHERE id = ${id}
              RETURNING *
            `;
        if (!rows.length) return res.status(404).json({ error: 'الامتحان غير موجود.' });
        return res.status(200).json({ exam: rows[0] });
      }

      if (!subjectId) return res.status(400).json({ error: 'معرف المادة مطلوب.' });
      const inserted = await sql`
        INSERT INTO exams (subject_id, exam_number, title_ar, exam_url, duration_seconds, is_published)
        VALUES (${subjectId}, ${examNumber}, ${title}, ${examUrlInput}, ${durationSec}, ${isPublished})
        RETURNING *
      `;
      const newExam = inserted[0];
      if (!examUrlInput) {
        const updated = await sql`
          UPDATE exams SET exam_url = ${`exam.html?examId=${newExam.id}`} WHERE id = ${newExam.id} RETURNING *
        `;
        return res.status(200).json({ exam: updated[0] });
      }
      return res.status(200).json({ exam: newExam });
    }

    if (action === 'delete_exam' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      if (!id) return res.status(400).json({ error: 'معرف الامتحان غير صالح.' });
      const rows = await sql`DELETE FROM exams WHERE id = ${id} RETURNING id`;
      if (!rows.length) return res.status(404).json({ error: 'الامتحان غير موجود.' });
      return res.status(200).json({ ok: true });
    }

    // 5. QUESTIONS
    if (action === 'questions' && req.method === 'GET') {
      const examId = requirePositiveInt(req.query?.examId);
      if (!examId) return res.status(400).json({ error: 'معرف الامتحان مطلوب.' });
      const questions = await sql`
        SELECT id, exam_id, external_id, question_type, question_text, options, correct_answer, explanation, rubric_keywords, sort_order
        FROM questions
        WHERE exam_id = ${examId}
        ORDER BY sort_order ASC, id ASC
      `;
      return res.status(200).json({ questions });
    }

    if (action === 'save_question' && req.method === 'POST') {
      const hasId = body?.id !== undefined && body?.id !== null && String(body.id).trim() !== '';
      const id = hasId ? requirePositiveInt(body.id) : null;
      if (hasId && !id) return res.status(400).json({ error: 'معرف السؤال غير صالح.' });
      const examId = requirePositiveInt(body?.exam_id);
      const qType = String(body?.question_type || 'tf');
      if (!['tf', 'mcq', 'essay'].includes(qType)) return res.status(400).json({ error: 'نوع السؤال غير صالح.' });
      const text = String(body?.question_text || '').trim().slice(0, 1500);
      if (!text) return res.status(400).json({ error: 'نص السؤال مطلوب.' });
      const explanation = String(body?.explanation || '').trim().slice(0, 4000);
      const options = qType === 'mcq' && Array.isArray(body?.options)
        ? body.options.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 6)
        : null;
      if (qType === 'mcq' && (!options || options.length < 2)) {
        return res.status(400).json({ error: 'سؤال الاختيار من متعدد يحتاج اختيارين على الأقل.' });
      }
      const correctAnswer = qType === 'essay'
        ? null
        : (qType === 'tf'
            ? (String(body?.correct_answer) === 'false' ? 'false' : 'true')
            : String(Math.max(0, Math.min(options.length - 1, Number(body?.correct_answer) || 0))));

      if (id) {
        const rows = await sql`
          UPDATE questions
          SET question_type = ${qType}, question_text = ${text}, options = ${options ? JSON.stringify(options) : null}::jsonb,
              correct_answer = ${correctAnswer}, explanation = ${explanation}
          WHERE id = ${id}
          RETURNING *
        `;
        if (!rows.length) return res.status(404).json({ error: 'السؤال غير موجود.' });
        return res.status(200).json({ question: rows[0] });
      }
      if (!examId) return res.status(400).json({ error: 'معرف الامتحان مطلوب.' });
      const maxRow = await sql`SELECT COALESCE(MAX(external_id), 0)::int AS max_ext, COALESCE(MAX(sort_order), 0)::int AS max_sort FROM questions WHERE exam_id = ${examId}`;
      const extId = (maxRow[0]?.max_ext || 0) + 1;
      const sortOrder = (maxRow[0]?.max_sort || 0) + 1;
      const rows = await sql`
        INSERT INTO questions (exam_id, external_id, question_type, question_text, options, correct_answer, explanation, sort_order)
        VALUES (${examId}, ${extId}, ${qType}, ${text}, ${options ? JSON.stringify(options) : null}::jsonb, ${correctAnswer}, ${explanation}, ${sortOrder})
        RETURNING *
      `;
      return res.status(200).json({ question: rows[0] });
    }

    if (action === 'delete_question' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      if (!id) return res.status(400).json({ error: 'معرف السؤال غير صالح.' });
      const rows = await sql`DELETE FROM questions WHERE id = ${id} RETURNING id`;
      if (!rows.length) return res.status(404).json({ error: 'السؤال غير موجود.' });
      return res.status(200).json({ ok: true });
    }

    if (action === 'bulk_import_questions' && req.method === 'POST') {
      const examId = requirePositiveInt(body?.exam_id);
      const items = Array.isArray(body?.questions) ? body.questions : [];
      if (!examId || !items.length) {
        return res.status(400).json({ error: 'اختر امتحاناً وأدخل قائمة أسئلة صالحة.' });
      }
      const examExists = await sql`SELECT id FROM exams WHERE id = ${examId} LIMIT 1`;
      if (!examExists.length) return res.status(404).json({ error: 'الامتحان غير موجود.' });

      const existing = await sql`SELECT LOWER(TRIM(question_text)) AS t FROM questions WHERE exam_id = ${examId}`;
      const existingSet = new Set(existing.map((r) => r.t));
      const maxRow = await sql`SELECT COALESCE(MAX(external_id), 0)::int AS max_ext, COALESCE(MAX(sort_order), 0)::int AS max_sort FROM questions WHERE exam_id = ${examId}`;
      let nextExt = (maxRow[0]?.max_ext || 0) + 1;
      let nextSort = (maxRow[0]?.max_sort || 0) + 1;

      const batch = [];
      let skipped = 0;
      let duplicates = 0;
      for (const q of items.slice(0, 200)) {
        const type = String(q?.type || q?.question_type || 'tf');
        const text = String(q?.text || q?.question_text || '').trim();
        if (!['tf', 'mcq', 'essay'].includes(type) || !text) { skipped++; continue; }
        const normText = text.toLowerCase();
        if (existingSet.has(normText)) { skipped++; duplicates++; continue; }
        const options = type === 'mcq' && Array.isArray(q.options) ? q.options.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6) : null;
        if (type === 'mcq' && (!options || options.length < 2)) { skipped++; continue; }
        let correct = null;
        if (type === 'tf') {
          const rawAns = String(q.correctAnswer ?? q.correct_answer ?? '').toLowerCase();
          if (rawAns !== 'true' && rawAns !== 'false') { skipped++; continue; }
          correct = rawAns;
        } else if (type === 'mcq') {
          const idx = Number(q.correctAnswer ?? q.correct_answer);
          if (!Number.isInteger(idx) || idx < 0 || idx >= options.length) { skipped++; continue; }
          correct = String(idx);
        }
        existingSet.add(normText);
        batch.push({
          external_id: nextExt++,
          question_type: type,
          question_text: text.slice(0, 1500),
          options,
          correct_answer: correct,
          explanation: String(q.explanation || '').trim().slice(0, 4000),
          sort_order: nextSort++
        });
      }

      if (batch.length) {
        await sql`
          INSERT INTO questions (exam_id, external_id, question_type, question_text, options, correct_answer, explanation, sort_order)
          SELECT ${examId}, r.external_id, r.question_type, r.question_text, r.options, r.correct_answer, r.explanation, r.sort_order
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS r(
            external_id int, question_type text, question_text text, options jsonb, correct_answer text, explanation text, sort_order int
          )
        `;
      }
      return res.status(200).json({ ok: true, imported: batch.length, skipped, duplicates });
    }

    // 6. FLASHCARDS
    if (action === 'flashcards' && req.method === 'GET') {
      const subjectId = requirePositiveInt(req.query?.subjectId);
      if (!subjectId) return res.status(400).json({ error: 'معرف المادة مطلوب.' });
      const flashcards = await sql`
        SELECT * FROM flashcards WHERE subject_id = ${subjectId} ORDER BY sort_order ASC, id ASC
      `;
      return res.status(200).json({ flashcards });
    }

    if (action === 'save_flashcard' && req.method === 'POST') {
      const hasId = body?.id !== undefined && body?.id !== null && String(body.id).trim() !== '';
      const id = hasId ? requirePositiveInt(body.id) : null;
      if (hasId && !id) return res.status(400).json({ error: 'معرف البطاقة غير صالح.' });
      const subjectId = requirePositiveInt(body?.subject_id);
      const front = String(body?.front_text || '').trim().slice(0, 800);
      const back = String(body?.back_text || '').trim().slice(0, 1500);
      const category = String(body?.category || 'عام').trim().slice(0, 60) || 'عام';
      if (!front || !back) return res.status(400).json({ error: 'وجها البطاقة مطلوبان.' });
      if (id) {
        const rows = await sql`
          UPDATE flashcards SET front_text = ${front}, back_text = ${back}, category = ${category} WHERE id = ${id} RETURNING *
        `;
        if (!rows.length) return res.status(404).json({ error: 'البطاقة غير موجودة.' });
        return res.status(200).json({ flashcard: rows[0] });
      }
      if (!subjectId) return res.status(400).json({ error: 'معرف المادة مطلوب.' });
      const rows = await sql`
        INSERT INTO flashcards (subject_id, front_text, back_text, category)
        VALUES (${subjectId}, ${front}, ${back}, ${category})
        RETURNING *
      `;
      return res.status(200).json({ flashcard: rows[0] });
    }

    if (action === 'delete_flashcard' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      if (!id) return res.status(400).json({ error: 'معرف البطاقة غير صالح.' });
      const rows = await sql`DELETE FROM flashcards WHERE id = ${id} RETURNING id`;
      if (!rows.length) return res.status(404).json({ error: 'البطاقة غير موجودة.' });
      return res.status(200).json({ ok: true });
    }

    if (action === 'generate_flashcards' && req.method === 'POST') {
      const subjectId = requirePositiveInt(body?.subject_id);
      if (!subjectId) return res.status(400).json({ error: 'معرف المادة مطلوب.' });
      const subExists = await sql`SELECT id FROM subjects WHERE id = ${subjectId} LIMIT 1`;
      if (!subExists.length) return res.status(404).json({ error: 'المادة غير موجودة.' });

      const qs = await sql`
        SELECT q.question_type, q.question_text, q.options, q.correct_answer, q.explanation
        FROM questions q
        JOIN exams e ON e.id = q.exam_id
        WHERE e.subject_id = ${subjectId}
        ORDER BY q.id ASC
        LIMIT 80
      `;
      if (!qs.length) return res.status(400).json({ error: 'لا توجد أسئلة لهذه المادة بعد لتوليد بطاقات منها.' });

      const existing = await sql`SELECT LOWER(TRIM(front_text)) AS f FROM flashcards WHERE subject_id = ${subjectId}`;
      const seen = new Set(existing.map((r) => r.f));
      const batch = [];
      for (const q of qs) {
        const front = q.question_text.trim();
        if (seen.has(front.toLowerCase())) continue;
        seen.add(front.toLowerCase());
        let ans = '';
        if (q.question_type === 'tf') ans = q.correct_answer === 'true' ? 'صح ✅' : 'خطأ ❌';
        else if (q.question_type === 'mcq' && Array.isArray(q.options)) ans = q.options[Number(q.correct_answer)] || '';
        const back = [ans, q.explanation].filter(Boolean).join('\n').slice(0, 1200);
        if (!back) continue;
        batch.push({
          front_text: front.slice(0, 800),
          back_text: back,
          category: q.question_type === 'tf' ? 'صح/خطأ' : (q.question_type === 'mcq' ? 'اختيار' : 'مقالي')
        });
      }
      if (batch.length) {
        await sql`
          INSERT INTO flashcards (subject_id, front_text, back_text, category)
          SELECT ${subjectId}, r.front_text, r.back_text, r.category
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS r(front_text text, back_text text, category text)
        `;
      }
      return res.status(200).json({ ok: true, created: batch.length });
    }

    // 7. SETTINGS
    if (action === 'save_settings' && req.method === 'POST') {
      const key = String(body?.key || '');
      if (key === 'ai_config') {
        const cfg = {
          enabled: body?.value?.enabled !== false,
          user_daily_limit: Math.max(1, Math.min(200, Number(body?.value?.user_daily_limit) || 15)),
          global_daily_limit: Math.max(10, Math.min(10000, Number(body?.value?.global_daily_limit) || 500))
        };
        await sql`
          INSERT INTO site_settings (setting_key, setting_value, updated_at)
          VALUES ('ai_config', ${JSON.stringify(cfg)}::jsonb, now())
          ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()
        `;
        return res.status(200).json({ ok: true, value: cfg });
      }
      if (key === 'announcement') {
        const val = {
          enabled: Boolean(body?.value?.enabled),
          text: String(body?.value?.text || '').trim().slice(0, 260),
          type: ['info', 'success', 'warning'].includes(body?.value?.type) ? body.value.type : 'info'
        };
        await sql`
          INSERT INTO site_settings (setting_key, setting_value, updated_at)
          VALUES ('announcement', ${JSON.stringify(val)}::jsonb, now())
          ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()
        `;
        return res.status(200).json({ ok: true, value: val });
      }
      if (key === 'welcome_popup') {
        const val = {
          enabled: Boolean(body?.value?.enabled),
          title: String(body?.value?.title || '').trim().slice(0, 120),
          body: String(body?.value?.body || '').trim().slice(0, 1500),
          button_text: String(body?.value?.button_text || 'حسناً').trim().slice(0, 60) || 'حسناً',
          show_once: body?.value?.show_once !== false,
          confetti: Boolean(body?.value?.confetti),
          version: body?.value?.bump_version ? String(Date.now()) : String(body?.value?.version || '1').slice(0, 40)
        };
        await sql`
          INSERT INTO site_settings (setting_key, setting_value, updated_at)
          VALUES ('welcome_popup', ${JSON.stringify(val)}::jsonb, now())
          ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()
        `;
        return res.status(200).json({ ok: true, value: val });
      }
      if (key === 'exam_features') {
        const val = {
          flashcards_enabled: Boolean(body?.value?.flashcards_enabled)
        };
        await sql`
          INSERT INTO site_settings (setting_key, setting_value, updated_at)
          VALUES ('exam_features', ${JSON.stringify(val)}::jsonb, now())
          ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()
        `;
        return res.status(200).json({ ok: true, value: val });
      }
      if (key === 'tg_config') {
        const val = {
          delete_service_messages: body?.value?.delete_service_messages !== false,
          invite_ttl_minutes: Math.max(5, Math.min(1440, Math.floor(Number(body?.value?.invite_ttl_minutes) || 15))),
          web_daily_limit: Math.max(5, Math.min(200, Math.floor(Number(body?.value?.web_daily_limit) || 30))),
          require_name_web: Boolean(body?.value?.require_name_web),
          welcome_text: String(body?.value?.welcome_text || '').trim().slice(0, 1000) ||
            'أهلاً بك في بوت تفعيل المذكرات 🛡️\n\nأرسل كود التفعيل المطبوع على المذكرة (حروف فقط كابيتال أو سمول، بدون شرطات — مثال: KRMFHTNP) ليتم توليد رابط دخول خاص بك لمرة واحدة فقط.'
        };
        await sql`
          INSERT INTO site_settings (setting_key, setting_value, updated_at)
          VALUES ('tg_config', ${JSON.stringify(val)}::jsonb, now())
          ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()
        `;
        return res.status(200).json({ ok: true, value: val });
      }
      return res.status(400).json({ error: 'مفتاح الإعدادات غير معروف.' });
    }

    // 8. REPORTS
    if (action === 'reports' && req.method === 'GET') {
      const reports = await sql`
        SELECT * FROM question_reports ORDER BY (status = 'open') DESC, created_at DESC LIMIT 100
      `;
      return res.status(200).json({ reports });
    }

    if (action === 'resolve_report' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      const status = body?.status === 'open' ? 'open' : (body?.status === 'delete' ? 'delete' : 'resolved');
      if (!id) return res.status(400).json({ error: 'معرف البلاغ غير صالح.' });
      if (status === 'delete') {
        const rows = await sql`DELETE FROM question_reports WHERE id = ${id} RETURNING id`;
        if (!rows.length) return res.status(404).json({ error: 'البلاغ غير موجود.' });
        return res.status(200).json({ ok: true, deleted: true });
      }
      const rows = await sql`
        UPDATE question_reports SET status = ${status} WHERE id = ${id} RETURNING *
      `;
      if (!rows.length) return res.status(404).json({ error: 'البلاغ غير موجود.' });
      return res.status(200).json({ report: rows[0] });
    }

    // 9. TELEGRAM BOT & MULTI-LIBRARY ONE-TIME ACCESS CODES
    if (action === 'tg_overview' && req.method === 'GET') {
      const [statsRows, channelsRows, eventsRows, cfgRows] = await Promise.all([
        sql`
          SELECT
            (SELECT COUNT(*)::int FROM tg_access_codes) AS total,
            (SELECT COUNT(*)::int FROM tg_access_codes WHERE status = 'unused') AS unused,
            (SELECT COUNT(*)::int FROM tg_access_codes WHERE status = 'used') AS used,
            (SELECT COUNT(*)::int FROM tg_access_codes WHERE status = 'revoked') AS revoked,
            (SELECT COUNT(*)::int FROM tg_access_codes WHERE joined_at IS NOT NULL) AS joined,
            (SELECT COUNT(*)::int FROM tg_code_events WHERE event_type IN ('duplicate_attempt', 'wrong_user_join', 'revoked_attempt')) AS fraud_alerts,
            (SELECT COUNT(*)::int FROM tg_code_events WHERE event_type = 'invalid_attempt') AS invalid_attempts
        `,
        sql`
          SELECT c.*,
                 COUNT(ac.id)::int AS total_codes,
                 COUNT(ac.id) FILTER (WHERE ac.status = 'unused')::int AS unused_codes,
                 COUNT(ac.id) FILTER (WHERE ac.status = 'used')::int AS used_codes,
                 COUNT(ac.id) FILTER (WHERE ac.status = 'revoked')::int AS revoked_codes,
                 COUNT(ac.id) FILTER (WHERE ac.joined_at IS NOT NULL)::int AS joined_codes
          FROM tg_channels c
          LEFT JOIN tg_access_codes ac ON ac.channel_id = c.id
          GROUP BY c.id
          ORDER BY c.id ASC
        `,
        sql`
          SELECT e.*, c.title_ar AS channel_title_ar
          FROM tg_code_events e
          LEFT JOIN tg_channels c ON c.id = e.channel_id
          ORDER BY e.created_at DESC
          LIMIT 60
        `,
        sql`SELECT setting_value FROM site_settings WHERE setting_key = 'tg_config' LIMIT 1`.catch(() => [])
      ]);
      const defaultCfg = {
        delete_service_messages: true,
        invite_ttl_minutes: 15,
        web_daily_limit: 30,
        require_name_web: false,
        welcome_text: 'أهلاً بك في بوت تفعيل المذكرات\n\nأرسل كود التفعيل المطبوع على المذكرة لتحصل على رابط الدخول الخاص بك.'
      };
      const tgConfig = { ...defaultCfg, ...(cfgRows?.[0]?.setting_value || {}) };
      const botUsername = String(process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '').trim();
      return res.status(200).json({
        stats: statsRows[0],
        channels: channelsRows,
        events: eventsRows,
        config: tgConfig,
        bot: {
          tokenConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
          botUsername: botUsername || null,
          webhookSecretConfigured: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET)
        }
      });
    }

    if (action === 'tg_save_channel' && req.method === 'POST') {
      const hasId = body?.id !== undefined && body?.id !== null && String(body.id).trim() !== '';
      const id = hasId ? requirePositiveInt(body.id) : null;
      if (hasId && !id) return res.status(400).json({ error: 'معرف القناة غير صالح.' });
      const title = String(body?.title_ar || '').trim().slice(0, 140);
      const slug = slugify(body?.slug || title, 'tg-channel');
      const chatIdRaw = String(body?.chat_id || '').trim().slice(0, 40);
      const chatId = chatIdRaw && /^-?\d{5,20}$/.test(chatIdRaw) ? chatIdRaw : (chatIdRaw ? null : null);
      if (chatIdRaw && !/^-?\d{5,20}$/.test(chatIdRaw)) {
        return res.status(400).json({ error: 'معرّف قناة تليجرام (Chat ID) يجب أن يكون رقماً مثل -1001234567890.' });
      }
      const description = String(body?.description || '').trim().slice(0, 300);
      const libraryName = String(body?.library_name || '').trim().slice(0, 80);
      const chatType = ['channel', 'supergroup', 'group'].includes(body?.chat_type) ? body.chat_type : 'channel';
      const useJoinRequest = body?.use_join_request !== false;
      const isDemo = Boolean(body?.is_demo) || !chatId;
      const isActive = body?.is_active !== false;
      if (!title) return res.status(400).json({ error: 'اسم المذكرة / القناة مطلوب.' });

      if (id) {
        const rows = await sql`
          UPDATE tg_channels
          SET slug = ${slug}, title_ar = ${title}, chat_id = ${chatId},
              chat_type = ${chatType}, library_name = ${libraryName},
              description = ${description}, use_join_request = ${useJoinRequest},
              is_demo = ${isDemo}, is_active = ${isActive}
          WHERE id = ${id}
          RETURNING *
        `;
        if (!rows.length) return res.status(404).json({ error: 'القناة غير موجودة.' });
        return res.status(200).json({ channel: rows[0] });
      }
      const rows = await sql`
        INSERT INTO tg_channels (slug, title_ar, chat_id, chat_type, library_name, description, use_join_request, is_demo, is_active)
        VALUES (${slug}, ${title}, ${chatId}, ${chatType}, ${libraryName}, ${description}, ${useJoinRequest}, ${isDemo}, ${isActive})
        RETURNING *
      `;
      return res.status(200).json({ channel: rows[0] });
    }

    if (action === 'tg_delete_channel' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      if (!id) return res.status(400).json({ error: 'معرف القناة غير صالح.' });
      const cnt = await sql`SELECT COUNT(*)::int AS c FROM tg_access_codes WHERE channel_id = ${id}`;
      if ((cnt[0]?.c || 0) > 0) {
        return res.status(400).json({ error: 'لا يمكن حذف قناة مرتبطة بأكواد مطبوعة — يمكنك إيقاف تفعيلها بدلاً من ذلك.' });
      }
      const rows = await sql`DELETE FROM tg_channels WHERE id = ${id} RETURNING id`;
      if (!rows.length) return res.status(404).json({ error: 'القناة غير موجودة.' });
      return res.status(200).json({ ok: true });
    }

    if (action === 'tg_codes' && req.method === 'GET') {
      const hasChannelId = req.query?.channelId !== undefined && req.query?.channelId !== null && String(req.query.channelId).trim() !== '';
      const channelId = hasChannelId ? requirePositiveInt(req.query.channelId) : null;
      if (hasChannelId && !channelId) return res.status(400).json({ error: 'معرف القناة غير صالح.' });
      const status = ['unused', 'used', 'revoked'].includes(req.query?.status) ? req.query.status : '';
      const search = String(req.query?.search || '').trim().slice(0, 80);
      const batch = String(req.query?.batch || '').trim().slice(0, 80);
      const likeTerm = search ? `%${search}%` : '';

      const codes = await sql`
        SELECT ac.*, c.title_ar AS channel_title_ar, c.is_demo AS channel_is_demo
        FROM tg_access_codes ac
        JOIN tg_channels c ON c.id = ac.channel_id
        WHERE (${channelId}::int IS NULL OR ac.channel_id = ${channelId}::int)
          AND (${status} = '' OR ac.status = ${status})
          AND (${batch} = '' OR ac.batch_label = ${batch})
          AND (${likeTerm} = '' OR ac.code ILIKE ${likeTerm} OR COALESCE(ac.student_name,'') ILIKE ${likeTerm} OR COALESCE(ac.student_phone,'') ILIKE ${likeTerm} OR COALESCE(ac.batch_label,'') ILIKE ${likeTerm})
        ORDER BY ac.id DESC
        LIMIT 500
      `;
      return res.status(200).json({ codes });
    }

    if (action === 'tg_generate_codes' && req.method === 'POST') {
      const channelId = requirePositiveInt(body?.channel_id);
      const count = Math.floor(Number(body?.count) || 0);
      const prefix = String(body?.prefix || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6);
      const codeLen = Math.max(6, Math.min(12, Math.floor(Number(body?.length) || 8)));
      const batchLabel = String(body?.batch_label || `دفعة-${getCairoDay()}`).trim().slice(0, 80);
      if (!channelId) return res.status(400).json({ error: 'اختر المذكرة / القناة أولاً.' });
      if (count < 1 || count > 500) return res.status(400).json({ error: 'عدد الأكواد يجب أن يكون بين 1 و 500 كود في الدفعة الواحدة.' });

      const chRows = await sql`SELECT id, title_ar FROM tg_channels WHERE id = ${channelId} LIMIT 1`;
      if (!chRows.length) return res.status(404).json({ error: 'القناة غير موجودة.' });

      // Letters-only unambiguous alphabet (excludes I and O) — NO digits, NO dashes, case-insensitive on redeem
      const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      const genPart = (len) => {
        const bytes = randomBytes(len);
        let out = '';
        for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
        return out;
      };
      const codeSet = new Set();
      while (codeSet.size < count) {
        codeSet.add(`${prefix}${genPart(codeLen)}`);
      }
      const batchArr = [...codeSet].map((code) => ({
        channel_id: channelId,
        code,
        batch_label: batchLabel
      }));
      const inserted = await sql`
        INSERT INTO tg_access_codes (channel_id, code, batch_label)
        SELECT r.channel_id, r.code, r.batch_label
        FROM jsonb_to_recordset(${JSON.stringify(batchArr)}::jsonb) AS r(channel_id int, code text, batch_label text)
        ON CONFLICT (code) DO NOTHING
        RETURNING id, channel_id, code, batch_label, status, created_at
      `;
      return res.status(200).json({ ok: true, created: inserted.length, batch_label: batchLabel, codes: inserted });
    }

async function tgBotCall(method, payload) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, skipped: true };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({}));
    return { ok: Boolean(res.ok && data.ok), description: data.description || '' };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function syncCodeRemovalToTelegram(row, { kickMember = false } = {}) {
  const stats = { revoked: 0, kicked: 0 };
  if (!process.env.TELEGRAM_BOT_TOKEN || !row?.tg_chat_id) return stats;
  if (row.invite_link && !String(row.invite_link).startsWith('DEMO://')) {
    const r = await tgBotCall('revokeChatInviteLink', {
      chat_id: row.tg_chat_id,
      invite_link: row.invite_link
    });
    if (r.ok) stats.revoked += 1;
  }
  if (kickMember && row.used_by_tg_id) {
    const b = await tgBotCall('banChatMember', {
      chat_id: row.tg_chat_id,
      user_id: Number(row.used_by_tg_id)
    });
    if (b.ok) {
      stats.kicked += 1;
      // Unban immediately so student isn't permanently blacklisted if they buy a legitimate copy later
      await tgBotCall('unbanChatMember', {
        chat_id: row.tg_chat_id,
        user_id: Number(row.used_by_tg_id),
        only_if_banned: true
      });
    }
  }
  return stats;
}

    if (action === 'tg_update_code_status' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      const nextStatus = String(body?.status || '');
      const resetOwner = Boolean(body?.reset_owner);
      const kickMember = Boolean(body?.kick_member);
      if (!id) return res.status(400).json({ error: 'معرف الكود غير صالح.' });
      if (!['unused', 'revoked'].includes(nextStatus)) {
        return res.status(400).json({ error: 'الحالة المطلوبة غير صالحة.' });
      }
      const existing = await sql`
        SELECT ac.*, ch.chat_id AS tg_chat_id
        FROM tg_access_codes ac
        JOIN tg_channels ch ON ch.id = ac.channel_id
        WHERE ac.id = ${id}
        LIMIT 1
      `;
      if (!existing.length) return res.status(404).json({ error: 'الكود غير موجود.' });

      const tgSync = await syncCodeRemovalToTelegram(existing[0], { kickMember });

      const rows = (nextStatus === 'unused' && resetOwner)
        ? await sql`
            UPDATE tg_access_codes
            SET status = 'unused', used_by_tg_id = NULL, used_by_username = NULL,
                student_name = NULL, student_phone = NULL, invite_link = NULL,
                invite_expires_at = NULL, used_at = NULL, joined_at = NULL, failed_attempts = 0
            WHERE id = ${id}
            RETURNING *
          `
        : await sql`
            UPDATE tg_access_codes SET status = ${nextStatus} WHERE id = ${id} RETURNING *
          `;
      return res.status(200).json({ code: rows[0], tgRevoked: tgSync.revoked, tgKicked: tgSync.kicked });
    }

    if (action === 'tg_delete_code' && req.method === 'POST') {
      const id = requirePositiveInt(body?.id);
      const kickMember = Boolean(body?.kick_member);
      if (!id) return res.status(400).json({ error: 'معرف الكود غير صالح.' });
      const existing = await sql`
        SELECT ac.*, ch.chat_id AS tg_chat_id
        FROM tg_access_codes ac
        JOIN tg_channels ch ON ch.id = ac.channel_id
        WHERE ac.id = ${id}
        LIMIT 1
      `;
      if (!existing.length) return res.status(404).json({ error: 'الكود غير موجود.' });
      const tgSync = await syncCodeRemovalToTelegram(existing[0], { kickMember });
      await sql`DELETE FROM tg_access_codes WHERE id = ${id}`;
      return res.status(200).json({ ok: true, tgRevoked: tgSync.revoked, tgKicked: tgSync.kicked });
    }

    if (action === 'tg_bulk_delete_codes' && req.method === 'POST') {
      const scope = ['ids', 'filtered', 'channel', 'all'].includes(body?.scope) ? body.scope : 'all';
      const kickMembers = Boolean(body?.kick_members);
      const hasCh = body?.channel_id !== undefined && body?.channel_id !== null && String(body.channel_id).trim() !== '';
      const channelId = hasCh ? requirePositiveInt(body.channel_id) : null;
      if (hasCh && !channelId) return res.status(400).json({ error: 'معرف القناة غير صالح.' });
      if (scope === 'channel' && !channelId) return res.status(400).json({ error: 'اختر المذكرة / القناة المراد حذف أكوادها.' });

      let targets = [];
      if (scope === 'ids') {
        const reqIds = Array.isArray(body?.ids)
          ? [...new Set(body.ids.map((x) => requirePositiveInt(x)).filter(Boolean))].slice(0, 500)
          : [];
        if (!reqIds.length) return res.status(400).json({ error: 'لم يتم تحديد أي أكواد للحذف.' });
        targets = await sql`
          SELECT ac.id, ac.invite_link, ac.used_by_tg_id, ch.chat_id AS tg_chat_id
          FROM tg_access_codes ac
          JOIN tg_channels ch ON ch.id = ac.channel_id
          WHERE ac.id = ANY(${reqIds}::bigint[])
        `;
      } else {
        const statusFilter = scope === 'filtered' && ['unused', 'used', 'revoked'].includes(body?.status) ? body.status : '';
        const search = scope === 'filtered' ? String(body?.search || '').trim().slice(0, 80) : '';
        const likeTerm = search ? `%${search}%` : '';
        const filterChId = scope === 'all' ? null : channelId;

        targets = await sql`
          SELECT ac.id, ac.invite_link, ac.used_by_tg_id, ch.chat_id AS tg_chat_id
          FROM tg_access_codes ac
          JOIN tg_channels ch ON ch.id = ac.channel_id
          WHERE (${filterChId}::int IS NULL OR ac.channel_id = ${filterChId}::int)
            AND (${statusFilter} = '' OR ac.status = ${statusFilter})
            AND (${likeTerm} = '' OR ac.code ILIKE ${likeTerm} OR COALESCE(ac.student_name,'') ILIKE ${likeTerm} OR COALESCE(ac.student_phone,'') ILIKE ${likeTerm} OR COALESCE(ac.batch_label,'') ILIKE ${likeTerm})
        `;
      }
      if (!targets.length) return res.status(200).json({ ok: true, deleted: 0, tgRevoked: 0, tgKicked: 0 });

      const ids = targets.map((r) => Number(r.id));
      const deletedRows = await sql`DELETE FROM tg_access_codes WHERE id = ANY(${ids}::bigint[]) RETURNING id`;

      let tgRevoked = 0;
      let tgKicked = 0;
      const syncTargets = targets.filter((r) => (r.invite_link && !String(r.invite_link).startsWith('DEMO://')) || (kickMembers && r.used_by_tg_id));
      for (let i = 0; i < syncTargets.length; i += 8) {
        const chunk = syncTargets.slice(i, i + 8);
        const results = await Promise.all(chunk.map((r) => syncCodeRemovalToTelegram(r, { kickMember: kickMembers })));
        for (const s of results) {
          tgRevoked += s.revoked;
          tgKicked += s.kicked;
        }
      }
      return res.status(200).json({ ok: true, deleted: deletedRows.length, tgRevoked, tgKicked });
    }

    if (action === 'tg_clear_events' && req.method === 'POST') {
      const deleted = await sql`DELETE FROM tg_code_events RETURNING id`;
      return res.status(200).json({ ok: true, deleted: deleted.length });
    }

    if (action === 'tg_set_webhook' && req.method === 'POST') {
      const token = process.env.TELEGRAM_BOT_TOKEN;
      if (!token) {
        return res.status(400).json({ error: 'أضف متغير TELEGRAM_BOT_TOKEN في Vercel أولاً ثم أعد المحاولة.' });
      }
      const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').trim();
      const proto = req.headers?.['x-forwarded-proto'] || 'https';
      if (!host) return res.status(400).json({ error: 'تعذر تحديد نطاق الموقع لتفعيل الـ Webhook.' });
      const webhookUrl = `${proto}://${host}/api/telegram`;
      const payload = {
        url: webhookUrl,
        allowed_updates: ['message', 'chat_join_request', 'my_chat_member'],
        ...(process.env.TELEGRAM_WEBHOOK_SECRET ? { secret_token: process.env.TELEGRAM_WEBHOOK_SECRET } : {})
      };
      const tgRes = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const tgData = await tgRes.json().catch(() => ({}));
      if (!tgRes.ok || !tgData.ok) {
        return res.status(502).json({ error: `فشل ربط Webhook بتليجرام: ${tgData.description || tgRes.status}` });
      }
      return res.status(200).json({ ok: true, webhookUrl });
    }

    if (action === 'ga_stats' && req.method === 'GET') {
      const propertyId = String(process.env.GA4_PROPERTY_ID || '').replace(/[^0-9]/g, '').trim();
      const saRaw = String(process.env.GA4_SERVICE_ACCOUNT_JSON || '').trim();
      if (!propertyId || !saRaw) {
        return res.status(200).json({
          configured: false,
          propertyIdConfigured: Boolean(propertyId),
          serviceAccountConfigured: Boolean(saRaw),
          propertyId: propertyId || null
        });
      }

      const days = Number(req.query?.days) === 30 ? 30 : 7;
      const cacheKey = `${propertyId}:${days}`;
      globalThis._bzGaCache = globalThis._bzGaCache || {};
      const cached = globalThis._bzGaCache[cacheKey];
      if (cached && cached.expiresAt > Date.now()) {
        return res.status(200).json({ ...cached.data, cached: true });
      }

      let sa;
      try {
        sa = JSON.parse(saRaw);
        if (!sa?.client_email || !sa?.private_key) {
          throw new Error('Missing client_email or private_key');
        }
      } catch {
        return res.status(400).json({
          configured: false,
          error: 'صيغة متغير GA4_SERVICE_ACCOUNT_JSON غير صالحة — يجب نسخ محتوى ملف JSON بالكامل.'
        });
      }

      const tokenCache = (globalThis._bzGaToken = globalThis._bzGaToken || { token: null, expiresAt: 0, email: '' });
      let accessToken = tokenCache.email === sa.client_email && tokenCache.token && tokenCache.expiresAt > Date.now()
        ? tokenCache.token
        : null;

      if (!accessToken) {
        const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
        const nowSec = Math.floor(Date.now() / 1000);
        const header = b64u({ alg: 'RS256', typ: 'JWT' });
        const claim = b64u({
          iss: sa.client_email,
          scope: 'https://www.googleapis.com/auth/analytics.readonly',
          aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
          iat: nowSec,
          exp: nowSec + 3600
        });
        const privateKey = String(sa.private_key).replace(/\\n/g, '\n');
        const signer = createSign('RSA-SHA256');
        signer.update(`${header}.${claim}`);
        signer.end();
        const sig = signer.sign(privateKey, 'base64url');
        const assertion = `${header}.${claim}.${sig}`;

        const tkRes = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion
          })
        });
        const tkData = await tkRes.json().catch(() => ({}));
        if (!tkRes.ok || !tkData.access_token) {
          return res.status(502).json({
            configured: true,
            error: `تعذر المصادقة مع Google OAuth: ${tkData.error_description || tkData.error || tkRes.status}`
          });
        }
        accessToken = tkData.access_token;
        tokenCache.token = accessToken;
        tokenCache.email = sa.client_email;
        tokenCache.expiresAt = Date.now() + Math.max(60, Number(tkData.expires_in || 3600) - 180) * 1000;
      }

      const gaHeaders = {
        Authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json'
      };
      const base = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}`;
      const startDate = `${days - 1}daysAgo`;

      const [rtRes, trendRes, pagesRes, devRes] = await Promise.all([
        fetch(`${base}:runRealtimeReport`, {
          method: 'POST',
          headers: gaHeaders,
          body: JSON.stringify({ metrics: [{ name: 'activeUsers' }] })
        }),
        fetch(`${base}:runReport`, {
          method: 'POST',
          headers: gaHeaders,
          body: JSON.stringify({
            dateRanges: [{ startDate, endDate: 'today' }],
            dimensions: [{ name: 'date' }],
            metrics: [{ name: 'activeUsers' }, { name: 'screenPageViews' }, { name: 'sessions' }],
            orderBys: [{ dimension: { dimensionName: 'date' } }]
          })
        }),
        fetch(`${base}:runReport`, {
          method: 'POST',
          headers: gaHeaders,
          body: JSON.stringify({
            dateRanges: [{ startDate, endDate: 'today' }],
            dimensions: [{ name: 'pagePath' }, { name: 'pageTitle' }],
            metrics: [{ name: 'screenPageViews' }, { name: 'activeUsers' }],
            orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
            limit: 20
          })
        }),
        fetch(`${base}:runReport`, {
          method: 'POST',
          headers: gaHeaders,
          body: JSON.stringify({
            dateRanges: [{ startDate, endDate: 'today' }],
            dimensions: [{ name: 'deviceCategory' }],
            metrics: [{ name: 'activeUsers' }]
          })
        })
      ]);

      if (!trendRes.ok) {
        const errJson = await trendRes.json().catch(() => ({}));
        const rawMsg = errJson?.error?.message || `HTTP ${trendRes.status}`;
        const hint = trendRes.status === 403
          ? ' — تأكد من تفعيل Google Analytics Data API وإضافة إيميل Service Account بصلاحية Viewer داخل GA4.'
          : '';
        return res.status(trendRes.status === 403 ? 403 : 502).json({
          configured: true,
          error: `تعذر جلب بيانات GA4: ${rawMsg}${hint}`
        });
      }

      const [rtJson, trendJson, pagesJson, devJson] = await Promise.all([
        rtRes.ok ? rtRes.json().catch(() => ({})) : {},
        trendRes.json().catch(() => ({})),
        pagesRes.ok ? pagesRes.json().catch(() => ({})) : {},
        devRes.ok ? devRes.json().catch(() => ({})) : {}
      ]);

      const realtimeUsers = Number(rtJson?.rows?.[0]?.metricValues?.[0]?.value || 0);
      const dayMap = new Map();
      let totalUsers = 0;
      let totalViews = 0;
      let totalSessions = 0;
      for (const r of trendJson?.rows || []) {
        const rawD = String(r.dimensionValues?.[0]?.value || '');
        if (rawD.length === 8) {
          const iso = `${rawD.slice(0, 4)}-${rawD.slice(4, 6)}-${rawD.slice(6, 8)}`;
          const u = Number(r.metricValues?.[0]?.value || 0);
          const v = Number(r.metricValues?.[1]?.value || 0);
          const s = Number(r.metricValues?.[2]?.value || 0);
          dayMap.set(iso, { day: iso, users: u, views: v, sessions: s });
          totalUsers += u;
          totalViews += v;
          totalSessions += s;
        }
      }
      const daily = [];
      for (let i = days - 1; i >= 0; i--) {
        const iso = getCairoDay(new Date(Date.now() - i * 86400000));
        daily.push(dayMap.get(iso) || { day: iso, users: 0, views: 0, sessions: 0 });
      }
      const topPages = (pagesJson?.rows || []).map((r) => ({
        path: String(r.dimensionValues?.[0]?.value || '/'),
        title: String(r.dimensionValues?.[1]?.value || '').slice(0, 80),
        views: Number(r.metricValues?.[0]?.value || 0),
        users: Number(r.metricValues?.[1]?.value || 0)
      }));
      const devices = (devJson?.rows || []).map((r) => ({
        device: String(r.dimensionValues?.[0]?.value || 'other'),
        users: Number(r.metricValues?.[0]?.value || 0)
      }));

      const data = {
        configured: true,
        propertyId,
        days,
        realtimeUsers,
        totals: { users: totalUsers, views: totalViews, sessions: totalSessions },
        daily,
        topPages,
        devices,
        fetchedAt: new Date().toISOString()
      };
      globalThis._bzGaCache[cacheKey] = { data, expiresAt: Date.now() + 5 * 60 * 1000 };
      return res.status(200).json(data);
    }

    return res.status(400).json({ error: `إجراء غير مدعوم: ${action}` });
  } catch (err) {
    return sendDbError(res, action, err);
  }
}
