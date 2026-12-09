-- Exams Module: Supabase Schema (Single Source of Truth for ALL Structured Exam Data)
-- Project: dwvicjxlgwcdmladabyl
-- Firebase Authentication remains the identity provider; Google Drive stores ONLY original uploaded exam files.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Core exams table
CREATE TABLE IF NOT EXISTS public.exams (
  id TEXT PRIMARY KEY,
  folder_code TEXT,
  exam_folder_id TEXT,
  title TEXT NOT NULL,
  source_file_name TEXT NOT NULL DEFAULT '',
  source_file_type TEXT NOT NULL DEFAULT 'manual',
  original_file_id TEXT NOT NULL DEFAULT '',
  is_published BOOLEAN NOT NULL DEFAULT false,
  linked_folder_id TEXT,
  linked_folder_name TEXT,
  parse_warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exams_published_folder
  ON public.exams (is_published, linked_folder_id)
  WHERE linked_folder_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_exams_updated_at
  ON public.exams (updated_at DESC);

-- 2. Exam questions table
CREATE TABLE IF NOT EXISTS public.exam_questions (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('true_false', 'single_choice', 'multiple_choice')),
  text TEXT NOT NULL DEFAULT '',
  question_order INTEGER NOT NULL CHECK (question_order >= 0),
  needs_review BOOLEAN NOT NULL DEFAULT false,
  review_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exam_questions_exam_order
  ON public.exam_questions (exam_id, question_order ASC);

-- 3. Exam choices table (answer key stored via is_correct, never exposed to students)
CREATE TABLE IF NOT EXISTS public.exam_choices (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES public.exam_questions(id) ON DELETE CASCADE,
  exam_id TEXT NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  text TEXT NOT NULL DEFAULT '',
  is_correct BOOLEAN NOT NULL DEFAULT false,
  choice_order INTEGER NOT NULL CHECK (choice_order >= 0)
);

CREATE INDEX IF NOT EXISTS idx_exam_choices_question_order
  ON public.exam_choices (question_id, choice_order ASC);

CREATE INDEX IF NOT EXISTS idx_exam_choices_exam
  ON public.exam_choices (exam_id);

-- 4. Exam-to-video-folder relationships table
CREATE TABLE IF NOT EXISTS public.exam_folder_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id TEXT NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL,
  folder_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_exam_folder_links UNIQUE (exam_id, folder_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_folder_links_folder
  ON public.exam_folder_links (folder_id);

-- 5. Security: Enable RLS and revoke direct client access (backend uses service_role)
ALTER TABLE public.exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_choices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_folder_links ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.exams FROM anon, authenticated;
REVOKE ALL ON TABLE public.exam_questions FROM anon, authenticated;
REVOKE ALL ON TABLE public.exam_choices FROM anon, authenticated;
REVOKE ALL ON TABLE public.exam_folder_links FROM anon, authenticated;
