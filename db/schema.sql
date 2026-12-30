-- BsmagaZone (بصمجة زون) — Neon Postgres Schema
-- Supports current academic year (4th Year Term 1), archived years (3rd Year Terms 1 & 2),
-- standalone custom-coded capsules (subjects.capsule_url), exams, questions, flashcards, and anonymous AI stats.

CREATE TABLE IF NOT EXISTS academic_terms (
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  year_number INT NOT NULL,
  term_number INT NOT NULL,
  title_ar TEXT NOT NULL,
  short_label_ar TEXT NOT NULL,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  is_default BOOLEAN NOT NULL DEFAULT false,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS subjects (
  id SERIAL PRIMARY KEY,
  term_id INT NOT NULL REFERENCES academic_terms(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  icon_class TEXT NOT NULL DEFAULT 'fas fa-book',
  theme_class TEXT NOT NULL DEFAULT 'theme-orange',
  hub_url TEXT,
  capsule_url TEXT,
  exam_summary_ar TEXT,
  exam_date_label TEXT,
  is_coming_soon BOOLEAN NOT NULL DEFAULT false,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (term_id, slug)
);

CREATE TABLE IF NOT EXISTS exams (
  id SERIAL PRIMARY KEY,
  subject_id INT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  exam_number INT NOT NULL DEFAULT 1,
  title_ar TEXT NOT NULL,
  exam_url TEXT,
  duration_seconds INT NOT NULL DEFAULT 7200,
  is_published BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (subject_id, exam_number)
);

CREATE TABLE IF NOT EXISTS questions (
  id SERIAL PRIMARY KEY,
  exam_id INT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  external_id INT,
  question_type TEXT NOT NULL CHECK (question_type IN ('tf', 'mcq', 'essay')),
  question_text TEXT NOT NULL,
  options JSONB,
  correct_answer TEXT,
  explanation TEXT NOT NULL DEFAULT '',
  rubric_keywords JSONB,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (exam_id, external_id)
);

CREATE TABLE IF NOT EXISTS flashcards (
  id SERIAL PRIMARY KEY,
  subject_id INT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  front_text TEXT NOT NULL,
  back_text TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'عام',
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS essay_evaluations (
  id BIGSERIAL PRIMARY KEY,
  exam_slug TEXT,
  provider TEXT NOT NULL,
  score INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_rate_limits (
  bucket_key TEXT NOT NULL,
  day_key TEXT NOT NULL,
  request_count INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (bucket_key, day_key)
);

CREATE TABLE IF NOT EXISTS site_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS question_reports (
  id BIGSERIAL PRIMARY KEY,
  exam_slug TEXT,
  question_external_id INT,
  question_text TEXT,
  note TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS study_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN ('answer', 'exam_finish')),
  subject_slug TEXT,
  exam_slug TEXT,
  question_external_id INT,
  question_text TEXT,
  is_correct BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subjects_term_id ON subjects(term_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_exams_subject_id ON exams(subject_id, exam_number);
CREATE INDEX IF NOT EXISTS idx_questions_exam_id ON questions(exam_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_flashcards_subject_id ON flashcards(subject_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_essay_evals_created_at ON essay_evaluations(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_rate_limits_day ON ai_rate_limits(day_key);
CREATE INDEX IF NOT EXISTS idx_question_reports_status ON question_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_study_events_created_at ON study_events(created_at DESC);

INSERT INTO site_settings (setting_key, setting_value)
VALUES
  ('announcement', '{"enabled":false,"text":"","type":"info"}'::jsonb),
  ('ai_config', '{"enabled":true,"user_daily_limit":15,"global_daily_limit":500}'::jsonb),
  ('welcome_popup', jsonb_build_object('enabled', false, 'title', 'عزيزي البصمجي ❤️', 'body', E'أهلاً بك في بصمجة زون!\nبالتوفيق في امتحاناتك.', 'button_text', 'حسناً', 'show_once', true, 'confetti', false, 'version', '1'))
ON CONFLICT (setting_key) DO NOTHING;

-- Library / SIMO Anti-Fraud One-Time Access Codes & Telegram Bot Integration
CREATE TABLE IF NOT EXISTS tg_channels (
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title_ar TEXT NOT NULL,
  chat_id TEXT,
  chat_type TEXT NOT NULL DEFAULT 'channel',
  library_name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  use_join_request BOOLEAN NOT NULL DEFAULT true,
  is_demo BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tg_access_codes (
  id BIGSERIAL PRIMARY KEY,
  channel_id INT NOT NULL REFERENCES tg_channels(id) ON DELETE CASCADE,
  code TEXT UNIQUE NOT NULL,
  batch_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'used', 'revoked')),
  used_by_tg_id BIGINT,
  used_by_username TEXT,
  student_name TEXT,
  student_phone TEXT,
  invite_link TEXT,
  invite_expires_at TIMESTAMPTZ,
  used_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ,
  failed_attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tg_code_events (
  id BIGSERIAL PRIMARY KEY,
  code_id BIGINT REFERENCES tg_access_codes(id) ON DELETE SET NULL,
  channel_id INT REFERENCES tg_channels(id) ON DELETE SET NULL,
  raw_code TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'activated', 'demo_activated', 'joined', 'duplicate_attempt',
    'invalid_attempt', 'revoked_attempt', 'wrong_user_join', 'error'
  )),
  tg_user_id BIGINT,
  tg_username TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tg_codes_channel_status ON tg_access_codes(channel_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tg_codes_tg_id ON tg_access_codes(used_by_tg_id);
CREATE INDEX IF NOT EXISTS idx_tg_events_created_at ON tg_code_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tg_events_type ON tg_code_events(event_type, created_at DESC);

INSERT INTO tg_channels (slug, title_ar, chat_id, description, use_join_request, is_demo, is_active)
VALUES (
  'simo-y4-individuals-2027',
  'SIMO — الفرقة الرابعة (أفراد) 2027',
  NULL,
  'نسخة تجريبية لعرض نظام الأكواد الفردية ومنع التزوير بالذكاء الاصطناعي للمكتبة',
  true,
  true,
  true
)
ON CONFLICT (slug) DO NOTHING;
