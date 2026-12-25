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

  const { examId, term, subject, exam = '1' } = req.query || {};

  try {
    const sql = neon(dbUrl);
    let examRows;

    if (examId && /^\d+$/.test(String(examId))) {
      examRows = await sql`
        SELECT
          e.id,
          e.exam_number,
          e.title_ar,
          e.duration_seconds,
          s.slug AS subject_slug,
          s.title_ar AS subject_title_ar,
          s.capsule_url,
          t.slug AS term_slug,
          t.title_ar AS term_title_ar
        FROM exams e
        JOIN subjects s ON s.id = e.subject_id
        JOIN academic_terms t ON t.id = s.term_id
        WHERE e.id = ${Number(examId)} AND e.is_published = true
        LIMIT 1
      `;
    } else if (term && subject && /^\d+$/.test(String(exam))) {
      examRows = await sql`
        SELECT
          e.id,
          e.exam_number,
          e.title_ar,
          e.duration_seconds,
          s.slug AS subject_slug,
          s.title_ar AS subject_title_ar,
          s.capsule_url,
          t.slug AS term_slug,
          t.title_ar AS term_title_ar
        FROM exams e
        JOIN subjects s ON s.id = e.subject_id
        JOIN academic_terms t ON t.id = s.term_id
        WHERE t.slug = ${String(term)}
          AND s.slug = ${String(subject)}
          AND e.exam_number = ${Number(exam)}
          AND e.is_published = true
        LIMIT 1
      `;
    } else {
      return res.status(400).json({
        error: 'Pass either examId or term + subject + exam'
      });
    }

    if (!examRows.length) {
      return res.status(404).json({ error: 'Exam not found' });
    }

    const examMeta = examRows[0];
    const questions = await sql`
      SELECT
        id,
        external_id,
        question_type AS type,
        question_text AS text,
        options,
        correct_answer AS "correctAnswer",
        explanation,
        rubric_keywords AS "rubricKeywords",
        sort_order
      FROM questions
      WHERE exam_id = ${examMeta.id}
      ORDER BY sort_order ASC, id ASC
    `;

    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({ exam: examMeta, questions });
  } catch (err) {
    console.error('exams error:', err?.message || err);
    return res.status(500).json({ error: 'Failed to load exam' });
  }
}
