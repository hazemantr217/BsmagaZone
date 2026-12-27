import { neon } from '@neondatabase/serverless';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    return res.status(503).json({ error: 'Database is not configured' });
  }

  try {
    const sql = neon(dbUrl);
    const [terms, subjects, settingsRows] = await Promise.all([
      sql`
        SELECT id, slug, year_number, term_number, title_ar, short_label_ar, is_archived, is_default, sort_order
        FROM academic_terms
        ORDER BY sort_order ASC, year_number DESC, term_number DESC
      `,
      sql`
        SELECT
          s.id,
          s.term_id,
          s.slug,
          s.title_ar,
          s.icon_class,
          s.theme_class,
          s.hub_url,
          s.capsule_url,
          s.exam_summary_ar,
          s.is_coming_soon,
          s.sort_order,
          COUNT(e.id)::int AS exam_count
        FROM subjects s
        LEFT JOIN exams e ON e.subject_id = s.id AND e.is_published = true
        GROUP BY s.id
        ORDER BY s.sort_order ASC, s.id ASC
      `,
      sql`
        SELECT setting_key, setting_value
        FROM site_settings
        WHERE setting_key IN ('announcement', 'welcome_popup')
      `.catch(() => [])
    ]);

    const byTerm = new Map();
    for (const s of subjects) {
      if (!byTerm.has(s.term_id)) byTerm.set(s.term_id, []);
      byTerm.get(s.term_id).push(s);
    }

    const payload = terms.map((t) => ({
      ...t,
      subjects: byTerm.get(t.id) || []
    }));

    const settingsMap = {};
    for (const r of (settingsRows || [])) settingsMap[r.setting_key] = r.setting_value;
    const announcement = settingsMap.announcement || { enabled: false, text: '', type: 'info' };
    const welcomePopup = settingsMap.welcome_popup || { enabled: false, title: '', body: '', button_text: 'حسناً', show_once: true, confetti: false, version: '1' };
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
    return res.status(200).json({ terms: payload, announcement, welcomePopup });
  } catch (err) {
    console.error('catalog error:', err?.message || err);
    return res.status(500).json({ error: 'Failed to load catalog' });
  }
}
