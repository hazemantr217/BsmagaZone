import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('Missing DATABASE_URL environment variable.');
  process.exit(1);
}

const sql = neon(dbUrl);

async function applySchema() {
  const schemaSql = readFileSync(resolve(rootDir, 'db/schema.sql'), 'utf8');
  // Execute each statement cleanly (ignoring comments & empty lines)
  const statements = schemaSql
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await sql.query(stmt);
  }
  console.log(`Schema applied (${statements.length} statements).`);
}

async function seedCatalog() {
  const terms = [
    {
      slug: 'y4-t1',
      year_number: 4,
      term_number: 1,
      title_ar: 'الفرقة الرابعة — الترم الأول',
      short_label_ar: 'الفرقة الرابعة',
      is_archived: false,
      is_default: true,
      sort_order: 1
    },
    {
      slug: 'y4-t2',
      year_number: 4,
      term_number: 2,
      title_ar: 'الفرقة الرابعة — الترم الثاني',
      short_label_ar: 'الترم الثاني',
      is_archived: false,
      is_default: false,
      sort_order: 2
    },
    {
      slug: 'y3-t2',
      year_number: 3,
      term_number: 2,
      title_ar: 'الفرقة الثالثة — الترم الثاني',
      short_label_ar: 'ثالثة — ترم 2',
      is_archived: true,
      is_default: false,
      sort_order: 3
    },
    {
      slug: 'y3-t1',
      year_number: 3,
      term_number: 1,
      title_ar: 'الفرقة الثالثة — الترم الأول',
      short_label_ar: 'ثالثة — ترم 1',
      is_archived: true,
      is_default: false,
      sort_order: 4
    }
  ];

  const termIds = {};
  for (const t of terms) {
    const rows = await sql`
      INSERT INTO academic_terms (slug, year_number, term_number, title_ar, short_label_ar, is_archived, is_default, sort_order)
      VALUES (${t.slug}, ${t.year_number}, ${t.term_number}, ${t.title_ar}, ${t.short_label_ar}, ${t.is_archived}, ${t.is_default}, ${t.sort_order})
      ON CONFLICT (slug) DO UPDATE SET
        title_ar = EXCLUDED.title_ar,
        short_label_ar = EXCLUDED.short_label_ar,
        is_archived = EXCLUDED.is_archived,
        is_default = EXCLUDED.is_default,
        sort_order = EXCLUDED.sort_order
      RETURNING id
    `;
    termIds[t.slug] = rows[0].id;
  }

  // Official Term 2 subjects (3rd year, archived)
  const y3t2Subjects = [
    { slug: 'models-individuals', title_ar: 'نماذج ونظريات للعمل مع الأفراد', icon: 'fas fa-users', theme: 'theme-orange', hub_url: 'subject1.html', capsule_url: 'الخريطة_الذهنية.html', summary: '3 امتحانات', sort: 1, exams: ['امتحان1.html', 'امتحان2.html', 'امتحان3.html'] },
    { slug: 'research-2', title_ar: 'البحث في الخدمة الاجتماعية 2', icon: 'fas fa-search', theme: 'theme-orange', hub_url: 'subject2.html', capsule_url: 'الخريطة_الذهنية_بحث2.html', summary: '3 امتحانات', sort: 2, exams: ['امتحان-بحث1.html', 'امتحان-بحث2.html', 'امتحان-بحث3.html'] },
    { slug: 'models-communities', title_ar: 'نماذج ونظريات للعمل مع المجتمعات', icon: 'fas fa-city', theme: 'theme-orange', hub_url: 'subject3.html', capsule_url: 'الخريطة_الذهنية_مجتمعات.html', summary: '3 امتحانات', sort: 3, exams: ['امتحان-مجتمعات1.html', 'امتحان-مجتمعات2.html', 'امتحان-مجتمعات3.html'] },
    { slug: 'models-groups', title_ar: 'نماذج ونظريات للعمل مع الجماعات', icon: 'fas fa-users-cog', theme: 'theme-orange', hub_url: 'subject4.html', capsule_url: 'الخريطة_الذهنية_جماعات.html', summary: '3 امتحانات', sort: 4, exams: ['امتحان-جماعات1.html', 'امتحان-جماعات2.html', 'امتحان-جماعات3.html'] },
    { slug: 'special-needs', title_ar: 'الخدمة الاجتماعية في مجال ذوي الاحتياجات الخاصة', icon: 'fas fa-wheelchair', theme: 'theme-orange', hub_url: 'subject5.html', capsule_url: 'الخريطة_الذهنية_ذوي.html', summary: '3 امتحانات', sort: 5, exams: ['امتحان-ذوي1.html', 'امتحان-ذوي2.html', 'امتحان-ذوي3.html'] },
    { slug: 'program-evaluation', title_ar: 'تقويم البرامج والمشروعات الاجتماعية', icon: 'fas fa-chart-line', theme: 'theme-orange', hub_url: 'subject6.html', capsule_url: 'الخريطة_الذهنية_تقويم.html', summary: '3 امتحانات', sort: 6, exams: ['امتحان-تقويم1.html', 'امتحان-تقويم2.html', 'امتحان-تقويم3.html'] },
    { slug: 'community-development', title_ar: 'تنمية المجتمعات المحلية', icon: 'fas fa-leaf', theme: 'theme-gold', hub_url: 'subject7.html', capsule_url: 'الخريطة_الذهنية_تنمية.html', summary: '4 امتحانات', sort: 7, exams: ['امتحان-تنمية1.html', 'امتحان-تنمية2.html', 'امتحان-تنمية3.html', 'امتحان-تنمية-سابق.html'] }
  ];

  // Official Term 1 subjects (3rd year, archived — exact names matching reference screenshot)
  const y3t1Subjects = [
    { slug: 'civil-society', title_ar: 'الخدمة الاجتماعية والمجتمع المدني', icon: 'fas fa-hands-helping', theme: 'theme-orange', hub_url: 'term1/civil_society/index.html', capsule_url: 'term1/civil_society/الخريطة_الذهنية.html', summary: '3 امتحانات تفاعلية', sort: 1, soon: false, exams: ['term1/civil_society/امتحان1.html', 'term1/civil_society/امتحان2.html', 'term1/civil_society/امتحان3.html'] },
    { slug: 'research-1', title_ar: 'البحث في الخدمة الاجتماعية 1', icon: 'fas fa-search', theme: 'theme-orange', hub_url: 'term1/research1/index.html', capsule_url: 'term1/research1/index.html', summary: 'امتحان تفاعلي شامل', sort: 2, soon: false, exams: ['term1/research1/index.html'] },
    { slug: 'communities', title_ar: 'العمليات المهنية للعمل مع المجتمعات', icon: 'fas fa-city', theme: 'theme-orange', hub_url: 'term1/communities/index.html', capsule_url: 'term1/communities/index.html', summary: 'امتحان تفاعلي شامل', sort: 3, soon: false, exams: ['term1/communities/index.html'] },
    { slug: 'individuals', title_ar: 'العمليات المهنية للعمل مع الأفراد', icon: 'fas fa-user', theme: 'theme-orange', hub_url: 'term1/individuals/index.html', capsule_url: 'term1/individuals/index.html', summary: 'امتحان تفاعلي شامل', sort: 4, soon: false, exams: ['term1/individuals/index.html'] },
    { slug: 'elderly-care', title_ar: 'الخدمة الاجتماعية في مجال رعاية المسنين', icon: 'fas fa-heart', theme: 'theme-orange', hub_url: 'term1/elderly_care/index.html', capsule_url: 'term1/elderly_care/الخريطة_الذهنية.html', summary: '3 امتحانات تفاعلية', sort: 5, soon: false, exams: ['term1/elderly_care/امتحان1.html', 'term1/elderly_care/امتحان2.html', 'term1/elderly_care/امتحان3.html'] },
    { slug: 'groups', title_ar: 'العمليات المهنية للعمل مع الجماعات', icon: 'fas fa-users', theme: 'theme-orange', hub_url: 'term1/groups/index.html', capsule_url: 'term1/groups/الخريطة_الذهنية.html', summary: '4 امتحانات تفاعلية', sort: 6, soon: false, exams: ['term1/groups/امتحان1.html', 'term1/groups/امتحان2.html', 'term1/groups/امتحان3.html', 'term1/groups/امتحان4.html'] },
    { slug: 'planning', title_ar: 'التخطيط للرعاية الاجتماعية', icon: 'fas fa-tasks', theme: 'theme-orange', hub_url: 'term1/planning/index.html', capsule_url: 'term1/planning/index.html', summary: 'امتحان تفاعلي + قديم', sort: 7, soon: false, exams: ['term1/planning/index.html', 'term1/planning/امتحان_قديم.html'] }
  ];

  const examTitles = ['الامتحان الأول', 'الامتحان الثاني', 'الامتحان الثالث', 'الامتحان الرابع'];

  for (const [termSlug, list] of [['y3-t2', y3t2Subjects], ['y3-t1', y3t1Subjects]]) {
    for (const s of list) {
      const subRows = await sql`
        INSERT INTO subjects (term_id, slug, title_ar, icon_class, theme_class, hub_url, capsule_url, exam_summary_ar, is_coming_soon, sort_order)
        VALUES (${termIds[termSlug]}, ${s.slug}, ${s.title_ar}, ${s.icon}, ${s.theme}, ${s.hub_url}, ${s.capsule_url}, ${s.summary}, ${Boolean(s.soon)}, ${s.sort})
        ON CONFLICT (term_id, slug) DO UPDATE SET
          title_ar = EXCLUDED.title_ar,
          icon_class = EXCLUDED.icon_class,
          theme_class = EXCLUDED.theme_class,
          hub_url = EXCLUDED.hub_url,
          capsule_url = EXCLUDED.capsule_url,
          exam_summary_ar = EXCLUDED.exam_summary_ar,
          is_coming_soon = EXCLUDED.is_coming_soon,
          sort_order = EXCLUDED.sort_order
        RETURNING id
      `;
      const subjectId = subRows[0].id;
      for (let i = 0; i < s.exams.length; i++) {
        await sql`
          INSERT INTO exams (subject_id, exam_number, title_ar, exam_url)
          VALUES (${subjectId}, ${i + 1}, ${examTitles[i] || `امتحان ${i + 1}`}, ${s.exams[i]})
          ON CONFLICT (subject_id, exam_number) DO UPDATE SET
            title_ar = EXCLUDED.title_ar,
            exam_url = EXCLUDED.exam_url
        `;
      }
    }
  }

  console.log('Catalog seeded (3 academic terms, 14 archived 3rd-year subjects, exams linked).');
}

async function seedQuestionsFromHtml() {
  const exams = await sql`
    SELECT e.id, e.exam_url, e.title_ar
    FROM exams e
    WHERE e.exam_url IS NOT NULL
    ORDER BY e.id ASC
  `;

  let totalQuestions = 0;
  for (const exam of exams) {
    const filePath = resolve(rootDir, exam.exam_url);
    let html;
    try {
      html = readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    const match = html.match(/const\s+questions\s*=\s*(\[[\s\S]*?\]);/);
    if (!match) continue;

    let parsed;
    try {
      // Safe local static parse of our own repository's JS array literal
      parsed = new Function(`"use strict"; return (${match[1]});`)();
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length === 0) continue;

    const batch = [];
    for (let i = 0; i < parsed.length; i++) {
      const q = parsed[i];
      if (!q || !['tf', 'mcq', 'essay'].includes(q.type)) continue;
      batch.push({
        external_id: Number.isFinite(Number(q.id)) ? Number(q.id) : i + 1,
        question_type: q.type,
        question_text: String(q.text || ''),
        options: Array.isArray(q.options) ? q.options : null,
        correct_answer: q.correctAnswer === undefined || q.correctAnswer === null ? null : String(q.correctAnswer),
        explanation: q.explanation ? String(q.explanation) : '',
        sort_order: i + 1
      });
    }
    if (!batch.length) continue;

    await sql`
      INSERT INTO questions (exam_id, external_id, question_type, question_text, options, correct_answer, explanation, sort_order)
      SELECT
        ${exam.id},
        r.external_id,
        r.question_type,
        r.question_text,
        r.options,
        r.correct_answer,
        r.explanation,
        r.sort_order
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS r(
        external_id int,
        question_type text,
        question_text text,
        options jsonb,
        correct_answer text,
        explanation text,
        sort_order int
      )
      ON CONFLICT (exam_id, external_id) DO UPDATE SET
        question_type = EXCLUDED.question_type,
        question_text = EXCLUDED.question_text,
        options = EXCLUDED.options,
        correct_answer = EXCLUDED.correct_answer,
        explanation = EXCLUDED.explanation,
        sort_order = EXCLUDED.sort_order
    `;
    totalQuestions += batch.length;
  }
  console.log(`Seeded/updated ${totalQuestions} questions across repository exams.`);
}

await applySchema();
await seedCatalog();
await seedQuestionsFromHtml();
console.log('Neon DB setup complete!');
