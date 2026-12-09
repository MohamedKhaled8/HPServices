-- Exams Module ONLY: Student attempts & results table in Supabase.
-- Firebase Authentication remains the identity provider; student_id stores verified Firebase UID.
-- Exam definitions & answer keys remain exclusively in Google Drive.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.exam_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  video_folder_key TEXT,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  score INTEGER NOT NULL CHECK (score >= 0),
  total_questions INTEGER NOT NULL CHECK (total_questions >= 0),
  percentage NUMERIC(5,2) NOT NULL CHECK (percentage >= 0 AND percentage <= 100),
  submission_id TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_exam_attempts_student_exam_attempt UNIQUE (student_id, exam_id, attempt_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_attempts_idempotency
  ON public.exam_attempts (student_id, exam_id, submission_id)
  WHERE submission_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_exam_attempts_student_submitted
  ON public.exam_attempts (student_id, exam_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_submitted
  ON public.exam_attempts (exam_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_attempts_folder
  ON public.exam_attempts (video_folder_key);

ALTER TABLE public.exam_attempts ENABLE ROW LEVEL SECURITY;

-- Revoke direct client access via anon/authenticated roles.
-- All reads/writes occur through verified backend endpoints using SUPABASE_SERVICE_ROLE_KEY.
REVOKE ALL ON TABLE public.exam_attempts FROM anon, authenticated;

-- Atomic server-side attempt allocation to prevent race conditions on concurrent submits.
CREATE OR REPLACE FUNCTION public.record_exam_attempt(
  p_student_id TEXT,
  p_exam_id TEXT,
  p_video_folder_key TEXT,
  p_answers JSONB,
  p_score INTEGER,
  p_total_questions INTEGER,
  p_percentage NUMERIC,
  p_submission_id TEXT DEFAULT NULL
)
RETURNS public.exam_attempts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.exam_attempts;
  v_next_attempt INTEGER;
  v_inserted public.exam_attempts;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_student_id || ':' || p_exam_id));

  IF p_submission_id IS NOT NULL AND length(trim(p_submission_id)) > 0 THEN
    SELECT * INTO v_existing
    FROM public.exam_attempts
    WHERE student_id = p_student_id
      AND exam_id = p_exam_id
      AND submission_id = p_submission_id
    LIMIT 1;

    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  SELECT COALESCE(MAX(attempt_number), 0) + 1
  INTO v_next_attempt
  FROM public.exam_attempts
  WHERE student_id = p_student_id
    AND exam_id = p_exam_id;

  INSERT INTO public.exam_attempts (
    student_id,
    exam_id,
    video_folder_key,
    attempt_number,
    answers,
    score,
    total_questions,
    percentage,
    submission_id,
    submitted_at,
    created_at
  )
  VALUES (
    p_student_id,
    p_exam_id,
    NULLIF(trim(COALESCE(p_video_folder_key, '')), ''),
    v_next_attempt,
    COALESCE(p_answers, '{}'::jsonb),
    p_score,
    p_total_questions,
    p_percentage,
    NULLIF(trim(COALESCE(p_submission_id, '')), ''),
    NOW(),
    NOW()
  )
  RETURNING * INTO v_inserted;

  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.record_exam_attempt(TEXT, TEXT, TEXT, JSONB, INTEGER, INTEGER, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_exam_attempt(TEXT, TEXT, TEXT, JSONB, INTEGER, INTEGER, NUMERIC, TEXT) TO service_role;
