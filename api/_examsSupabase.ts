import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  ExamChoice,
  ExamDocument,
  ExamIndexEntry,
  ExamQuestion,
  ExamQuestionType,
  ExamSettings,
} from './_examsTypes.js';

export interface ExamAttemptRow {
  id: string;
  student_id: string;
  exam_id: string;
  video_folder_key: string | null;
  attempt_number: number;
  answers: Record<string, string[]>;
  score: number;
  total_questions: number;
  percentage: number;
  submission_id: string | null;
  submitted_at: string;
  created_at: string;
}

interface ExamRow {
  id: string;
  folder_code: string | null;
  exam_folder_id: string | null;
  title: string;
  source_file_name: string;
  source_file_type: string;
  original_file_id: string;
  is_published: boolean;
  linked_folder_id: string | null;
  linked_folder_name: string | null;
  parse_warnings: unknown;
  settings: unknown;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface ExamQuestionRow {
  id: string;
  exam_id: string;
  type: ExamQuestionType;
  text: string;
  question_order: number;
  needs_review: boolean;
  review_reason: string | null;
}

interface ExamChoiceRow {
  id: string;
  question_id: string;
  exam_id: string;
  text: string;
  is_correct: boolean;
  choice_order: number;
}

let cachedClient: SupabaseClient | null = null;

export function getSupabaseAdminClient(): SupabaseClient {
  if (cachedClient) return cachedClient;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!url) {
    throw new Error('CONFIG_ERROR: إعداد SUPABASE_URL غير متوفر على الخادم.');
  }
  if (!serviceRoleKey) {
    throw new Error(
      'CONFIG_ERROR: مفتاح SUPABASE_SERVICE_ROLE_KEY غير مضبوط في بيئة الخادم.'
    );
  }

  cachedClient = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cachedClient;
}

function mapSupabaseError(err: { code?: string; message?: string }, action: string): Error {
  const msg = String(err?.message || '');
  const code = String(err?.code || '');
  if (
    code === '42P01' ||
    code === 'PGRST205' ||
    (/(exams|exam_questions|exam_choices|exam_folder_links|exam_attempts)/i.test(msg) &&
      /not find|does not exist/i.test(msg))
  ) {
    return new Error(
      'SCHEMA_ERROR: جداول الامتحانات غير موجودة في Supabase. يرجى تنفيذ ملف الترحيل supabase/migrations/20261209_exams_schema.sql أولاً.'
    );
  }
  return new Error(`Supabase ${action} failed: ${msg || code || 'Unknown error'}`);
}

function assembleExamDocument(
  row: ExamRow,
  questionRows: ExamQuestionRow[],
  choiceRows: ExamChoiceRow[]
): ExamDocument {
  const choicesByQ = new Map<string, ExamChoiceRow[]>();
  for (const c of choiceRows) {
    const list = choicesByQ.get(c.question_id) || [];
    list.push(c);
    choicesByQ.set(c.question_id, list);
  }

  const questions: ExamQuestion[] = questionRows
    .slice()
    .sort((a, b) => a.question_order - b.question_order)
    .map((q) => {
      const qChoices = (choicesByQ.get(q.id) || [])
        .slice()
        .sort((a, b) => a.choice_order - b.choice_order);
      const choices: ExamChoice[] = qChoices.map((c) => ({ id: c.id, text: c.text }));
      const correctChoiceIds = qChoices.filter((c) => c.is_correct).map((c) => c.id);
      return {
        id: q.id,
        type: q.type,
        text: q.text,
        choices,
        correctChoiceIds,
        needsReview: Boolean(q.needs_review),
        ...(q.review_reason ? { reviewReason: q.review_reason } : {}),
      };
    });

  return {
    id: row.id,
    ...(row.folder_code ? { folderCode: row.folder_code } : {}),
    ...(row.exam_folder_id ? { examFolderId: row.exam_folder_id } : {}),
    title: row.title,
    sourceFileName: row.source_file_name || '',
    sourceFileType: row.source_file_type || 'manual',
    originalFileId: row.original_file_id || '',
    isPublished: Boolean(row.is_published),
    linkedFolderId: row.linked_folder_id ?? null,
    linkedFolderName: row.linked_folder_name ?? null,
    questions,
    parseWarnings: Array.isArray(row.parse_warnings) ? row.parse_warnings.map(String) : [],
    settings:
      row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings)
        ? (row.settings as ExamSettings)
        : {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by || '',
  };
}

async function replaceExamQuestionsInSupabase(
  sb: SupabaseClient,
  examId: string,
  questions: ExamQuestion[]
): Promise<void> {
  const delRes = await sb.from('exam_questions').delete().eq('exam_id', examId);
  if (delRes.error) throw mapSupabaseError(delRes.error, 'delete exam_questions');

  if (questions.length === 0) return;

  const qRows = questions.map((q, idx) => ({
    id: q.id,
    exam_id: examId,
    type: q.type,
    text: q.text,
    question_order: idx,
    needs_review: Boolean(q.needsReview),
    review_reason: q.reviewReason || null,
  }));

  const qIns = await sb.from('exam_questions').insert(qRows);
  if (qIns.error) throw mapSupabaseError(qIns.error, 'insert exam_questions');

  const cRows: Array<{
    id: string;
    question_id: string;
    exam_id: string;
    text: string;
    is_correct: boolean;
    choice_order: number;
  }> = [];

  for (const q of questions) {
    const correctSet = new Set(q.correctChoiceIds || []);
    q.choices.forEach((c, cIdx) => {
      cRows.push({
        id: c.id,
        question_id: q.id,
        exam_id: examId,
        text: c.text,
        is_correct: correctSet.has(c.id),
        choice_order: cIdx,
      });
    });
  }

  if (cRows.length > 0) {
    const cIns = await sb.from('exam_choices').insert(cRows);
    if (cIns.error) throw mapSupabaseError(cIns.error, 'insert exam_choices');
  }
}

export async function listExistingFolderCodesFromSupabase(): Promise<string[]> {
  const sb = getSupabaseAdminClient();
  const res = await sb.from('exams').select('folder_code').not('folder_code', 'is', null);
  if (res.error) throw mapSupabaseError(res.error, 'listExistingFolderCodes');
  return (res.data || [])
    .map((r: { folder_code: string | null }) => r.folder_code || '')
    .filter(Boolean);
}

export async function listAdminExamsFromSupabase(): Promise<ExamIndexEntry[]> {
  const sb = getSupabaseAdminClient();
  const [examsRes, qRes] = await Promise.all([
    // Without `settings`: it can hold a whole uploaded page.
    sb
      .from('exams')
      .select(
        'id, folder_code, exam_folder_id, title, source_file_name, source_file_type, original_file_id, is_published, linked_folder_id, linked_folder_name, created_at, updated_at'
      )
      .order('updated_at', { ascending: false }),
    sb.from('exam_questions').select('exam_id, needs_review'),
  ]);

  if (examsRes.error) throw mapSupabaseError(examsRes.error, 'listAdminExams');
  if (qRes.error) throw mapSupabaseError(qRes.error, 'listAdminExamQuestions');

  const counts = new Map<string, { total: number; needsReview: number }>();
  for (const row of (qRes.data || []) as Array<{ exam_id: string; needs_review: boolean }>) {
    const cur = counts.get(row.exam_id) || { total: 0, needsReview: 0 };
    cur.total += 1;
    if (row.needs_review) cur.needsReview += 1;
    counts.set(row.exam_id, cur);
  }

  return ((examsRes.data || []) as ExamRow[]).map((row) => {
    const c = counts.get(row.id) || { total: 0, needsReview: 0 };
    return {
      id: row.id,
      ...(row.folder_code ? { folderCode: row.folder_code } : {}),
      ...(row.exam_folder_id ? { examFolderId: row.exam_folder_id } : {}),
      title: row.title,
      sourceFileName: row.source_file_name || '',
      sourceFileType: row.source_file_type || 'manual',
      originalFileId: row.original_file_id || '',
      isPublished: Boolean(row.is_published),
      linkedFolderId: row.linked_folder_id ?? null,
      linkedFolderName: row.linked_folder_name ?? null,
      questionCount: c.total,
      needsReviewCount: c.needsReview,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export async function getExamByIdFromSupabase(examId: string): Promise<ExamDocument | null> {
  const sb = getSupabaseAdminClient();
  const examRes = await sb.from('exams').select('*').eq('id', examId).maybeSingle();
  if (examRes.error) throw mapSupabaseError(examRes.error, 'getExamById');
  if (!examRes.data) return null;

  const [qRes, cRes] = await Promise.all([
    sb
      .from('exam_questions')
      .select('*')
      .eq('exam_id', examId)
      .order('question_order', { ascending: true }),
    sb
      .from('exam_choices')
      .select('*')
      .eq('exam_id', examId)
      .order('choice_order', { ascending: true }),
  ]);

  if (qRes.error) throw mapSupabaseError(qRes.error, 'getExamQuestions');
  if (cRes.error) throw mapSupabaseError(cRes.error, 'getExamChoices');

  return assembleExamDocument(
    examRes.data as ExamRow,
    (qRes.data || []) as ExamQuestionRow[],
    (cRes.data || []) as ExamChoiceRow[]
  );
}

export async function createExamInSupabase(doc: ExamDocument): Promise<ExamDocument> {
  const sb = getSupabaseAdminClient();
  const examIns = await sb
    .from('exams')
    .insert({
      id: doc.id,
      folder_code: doc.folderCode || null,
      exam_folder_id: doc.examFolderId || null,
      title: doc.title,
      source_file_name: doc.sourceFileName || '',
      source_file_type: doc.sourceFileType || 'manual',
      original_file_id: doc.originalFileId || '',
      is_published: Boolean(doc.isPublished),
      linked_folder_id: doc.linkedFolderId ?? null,
      linked_folder_name: doc.linkedFolderName ?? null,
      parse_warnings: doc.parseWarnings || [],
      settings: doc.settings || {},
      created_by: doc.createdBy || '',
      created_at: doc.createdAt,
      updated_at: doc.updatedAt,
    })
    .select('*')
    .single();

  if (examIns.error) throw mapSupabaseError(examIns.error, 'createExam');

  await replaceExamQuestionsInSupabase(sb, doc.id, doc.questions);

  if (doc.linkedFolderId) {
    const linkIns = await sb.from('exam_folder_links').upsert(
      {
        exam_id: doc.id,
        folder_id: doc.linkedFolderId,
        folder_name: doc.linkedFolderName || doc.linkedFolderId,
      },
      { onConflict: 'exam_id,folder_id' }
    );
    if (linkIns.error) throw mapSupabaseError(linkIns.error, 'createExamFolderLink');
  }

  return (await getExamByIdFromSupabase(doc.id)) as ExamDocument;
}

export async function updateExamInSupabase(
  examId: string,
  patch: {
    title?: string;
    isPublished?: boolean;
    questions?: ExamQuestion[];
    settings?: ExamSettings;
  },
  expectedUpdatedAt?: string
): Promise<ExamDocument> {
  const sb = getSupabaseAdminClient();
  const existing = await getExamByIdFromSupabase(examId);
  if (!existing) {
    throw new Error('NOT_FOUND: Exam not found');
  }
  if (expectedUpdatedAt && existing.updatedAt !== expectedUpdatedAt) {
    throw new Error('CONFLICT: تم تعديل الامتحان من جلسة أخرى. يرجى التحديث.');
  }

  const nextUpdatedAt = new Date().toISOString();
  const updRes = await sb
    .from('exams')
    .update({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.isPublished !== undefined ? { is_published: patch.isPublished } : {}),
      ...(patch.settings !== undefined ? { settings: patch.settings } : {}),
      updated_at: nextUpdatedAt,
    })
    .eq('id', examId)
    .select('*')
    .single();

  if (updRes.error) throw mapSupabaseError(updRes.error, 'updateExam');

  if (patch.questions !== undefined) {
    await replaceExamQuestionsInSupabase(sb, examId, patch.questions);
  }

  return (await getExamByIdFromSupabase(examId)) as ExamDocument;
}

export async function linkExamFolderInSupabase(
  examId: string,
  folderId: string | null,
  folderName: string | null
): Promise<ExamDocument> {
  const sb = getSupabaseAdminClient();
  const cleanFolderId = folderId ? String(folderId).trim() : null;
  const cleanFolderName = cleanFolderId ? String(folderName || cleanFolderId).trim() : null;

  const updRes = await sb
    .from('exams')
    .update({
      linked_folder_id: cleanFolderId,
      linked_folder_name: cleanFolderName,
      updated_at: new Date().toISOString(),
    })
    .eq('id', examId)
    .select('id')
    .maybeSingle();

  if (updRes.error) throw mapSupabaseError(updRes.error, 'linkExamFolder');
  if (!updRes.data) throw new Error('NOT_FOUND: Exam not found');

  const delLinks = await sb.from('exam_folder_links').delete().eq('exam_id', examId);
  if (delLinks.error) throw mapSupabaseError(delLinks.error, 'clearExamFolderLinks');

  if (cleanFolderId) {
    const insLink = await sb.from('exam_folder_links').insert({
      exam_id: examId,
      folder_id: cleanFolderId,
      folder_name: cleanFolderName || cleanFolderId,
    });
    if (insLink.error) throw mapSupabaseError(insLink.error, 'insertExamFolderLink');
  }

  return (await getExamByIdFromSupabase(examId)) as ExamDocument;
}

export async function deleteExamInSupabase(
  examId: string
): Promise<{ originalFileId: string; examFolderId: string }> {
  const sb = getSupabaseAdminClient();
  const existingRes = await sb
    .from('exams')
    .select('id, original_file_id, exam_folder_id')
    .eq('id', examId)
    .maybeSingle();

  if (existingRes.error) throw mapSupabaseError(existingRes.error, 'findExamForDelete');
  if (!existingRes.data) throw new Error('NOT_FOUND: Exam not found');

  const delRes = await sb.from('exams').delete().eq('id', examId);
  if (delRes.error) throw mapSupabaseError(delRes.error, 'deleteExam');

  return {
    originalFileId: String((existingRes.data as { original_file_id?: string }).original_file_id || ''),
    examFolderId: String((existingRes.data as { exam_folder_id?: string }).exam_folder_id || ''),
  };
}

export async function listPublishedExamsByFolderFromSupabase(folderId: string): Promise<
  Array<{
    id: string;
    title: string;
    questionCount: number;
    linkedFolderId: string;
    updatedAt: string;
  }>
> {
  const cleanFolderId = folderId.trim();
  if (!cleanFolderId) return [];

  const sb = getSupabaseAdminClient();
  const [directRes, linksRes] = await Promise.all([
    sb
      .from('exams')
      .select('id, title, linked_folder_id, updated_at, created_at')
      .eq('is_published', true)
      .eq('linked_folder_id', cleanFolderId)
      .order('created_at', { ascending: true }),
    sb.from('exam_folder_links').select('exam_id').eq('folder_id', cleanFolderId),
  ]);

  if (directRes.error) throw mapSupabaseError(directRes.error, 'listPublishedExamsByFolder');
  if (linksRes.error) throw mapSupabaseError(linksRes.error, 'listPublishedExamFolderLinks');

  const directRows = (directRes.data || []) as Array<{
    id: string;
    title: string;
    linked_folder_id: string | null;
    updated_at: string;
  }>;
  const directIds = new Set(directRows.map((r) => r.id));
  const extraIds = ((linksRes.data || []) as Array<{ exam_id: string }>)
    .map((r) => r.exam_id)
    .filter((id) => id && !directIds.has(id));

  let rows = directRows;
  if (extraIds.length > 0) {
    const extraRes = await sb
      .from('exams')
      .select('id, title, linked_folder_id, updated_at, created_at')
      .eq('is_published', true)
      .in('id', extraIds)
      .order('created_at', { ascending: true });
    if (extraRes.error) throw mapSupabaseError(extraRes.error, 'listExtraPublishedExamsByFolder');
    rows = [...directRows, ...((extraRes.data || []) as typeof directRows)];
  }

  if (rows.length === 0) return [];

  const examIds = rows.map((r) => r.id);
  const qRes = await sb.from('exam_questions').select('exam_id').in('exam_id', examIds);
  if (qRes.error) throw mapSupabaseError(qRes.error, 'countPublishedExamQuestions');

  const counts = new Map<string, number>();
  for (const q of (qRes.data || []) as Array<{ exam_id: string }>) {
    counts.set(q.exam_id, (counts.get(q.exam_id) || 0) + 1);
  }

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    questionCount: counts.get(r.id) || 0,
    linkedFolderId: cleanFolderId,
    updatedAt: r.updated_at,
  }));
}

export interface PublishedFolderExamSummary {
  id: string;
  title: string;
  questionCount: number;
  linkedFolderId: string;
  updatedAt: string;
}

/**
 * Batch variant of listPublishedExamsByFolderFromSupabase:
 * returns ALL published exams grouped by their linked video-folder id in a single
 * round-trip, so the student UI can prefetch the "ابدأ الاختبار" button state instead
 * of fetching per-folder after the user opens it.
 */
export async function listPublishedExamsGroupedByFolderFromSupabase(): Promise<
  Record<string, PublishedFolderExamSummary[]>
> {
  const sb = getSupabaseAdminClient();
  const [examsRes, linksRes] = await Promise.all([
    sb
      .from('exams')
      .select('id, title, linked_folder_id, updated_at, created_at')
      .eq('is_published', true)
      .order('created_at', { ascending: true })
      .limit(1000),
    sb.from('exam_folder_links').select('exam_id, folder_id').limit(2000),
  ]);

  if (examsRes.error) throw mapSupabaseError(examsRes.error, 'listPublishedExamsGroupedByFolder');
  if (linksRes.error) throw mapSupabaseError(linksRes.error, 'listPublishedExamFolderLinks');

  const rows = (examsRes.data || []) as Array<{
    id: string;
    title: string;
    linked_folder_id: string | null;
    updated_at: string;
    created_at: string;
  }>;

  if (rows.length === 0) return {};

  const examById = new Map<string, (typeof rows)[number]>();
  for (const row of rows) examById.set(row.id, row);

  const folderToExamIds = new Map<string, Set<string>>();
  const addToFolder = (folderId: string | null | undefined, examId: string) => {
    const cleanFolderId = String(folderId || '').trim();
    if (!cleanFolderId || !examById.has(examId)) return;
    const set = folderToExamIds.get(cleanFolderId) || new Set<string>();
    set.add(examId);
    folderToExamIds.set(cleanFolderId, set);
  };

  for (const row of rows) addToFolder(row.linked_folder_id, row.id);
  for (const link of (linksRes.data || []) as Array<{ exam_id: string; folder_id: string | null }>) {
    addToFolder(link.folder_id, link.exam_id);
  }

  if (folderToExamIds.size === 0) return {};

  const examIds = Array.from(examById.keys());
  const qRes = await sb.from('exam_questions').select('exam_id').in('exam_id', examIds);
  if (qRes.error) throw mapSupabaseError(qRes.error, 'countPublishedExamQuestions');

  const counts = new Map<string, number>();
  for (const q of (qRes.data || []) as Array<{ exam_id: string }>) {
    counts.set(q.exam_id, (counts.get(q.exam_id) || 0) + 1);
  }

  const grouped: Record<string, PublishedFolderExamSummary[]> = {};
  for (const [folderId, ids] of folderToExamIds) {
    const summaries: PublishedFolderExamSummary[] = [];
    for (const examId of ids) {
      const row = examById.get(examId);
      if (!row) continue;
      summaries.push({
        id: row.id,
        title: row.title,
        questionCount: counts.get(row.id) || 0,
        linkedFolderId: folderId,
        updatedAt: row.updated_at,
      });
    }
    if (summaries.length > 0) grouped[folderId] = summaries;
  }

  return grouped;
}

export async function getExamTitlesMapFromSupabase(examIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const uniqueIds = Array.from(new Set(examIds.filter(Boolean)));
  if (uniqueIds.length === 0) return map;

  const sb = getSupabaseAdminClient();
  const res = await sb.from('exams').select('id, title').in('id', uniqueIds);
  if (res.error) throw mapSupabaseError(res.error, 'getExamTitlesMap');

  for (const row of (res.data || []) as Array<{ id: string; title: string }>) {
    map.set(row.id, row.title);
  }
  return map;
}

export async function recordExamAttemptInSupabase(input: {
  studentId: string;
  examId: string;
  videoFolderKey: string | null;
  answers: Record<string, string[]>;
  score: number;
  totalQuestions: number;
  percentage: number;
  submissionId?: string;
}): Promise<ExamAttemptRow> {
  const sb = getSupabaseAdminClient();
  const submissionId = input.submissionId?.trim() || null;

  const rpcRes = await sb.rpc('record_exam_attempt', {
    p_student_id: input.studentId,
    p_exam_id: input.examId,
    p_video_folder_key: input.videoFolderKey,
    p_answers: input.answers,
    p_score: input.score,
    p_total_questions: input.totalQuestions,
    p_percentage: input.percentage,
    p_submission_id: submissionId,
  });

  if (!rpcRes.error && rpcRes.data) {
    return rpcRes.data as ExamAttemptRow;
  }

  const rpcMsg = rpcRes.error?.message || '';
  if (rpcRes.error && !/record_exam_attempt/i.test(rpcMsg)) {
    throw mapSupabaseError(rpcRes.error, 'record_exam_attempt');
  }

  if (submissionId) {
    const existing = await sb
      .from('exam_attempts')
      .select('*')
      .eq('student_id', input.studentId)
      .eq('exam_id', input.examId)
      .eq('submission_id', submissionId)
      .maybeSingle();
    if (existing.error) throw mapSupabaseError(existing.error, 'idempotency lookup');
    if (existing.data) return existing.data as ExamAttemptRow;
  }

  for (let retry = 0; retry < 5; retry += 1) {
    const latest = await sb
      .from('exam_attempts')
      .select('attempt_number')
      .eq('student_id', input.studentId)
      .eq('exam_id', input.examId)
      .order('attempt_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latest.error) throw mapSupabaseError(latest.error, 'attempt number lookup');
    const nextAttempt = ((latest.data as { attempt_number?: number } | null)?.attempt_number || 0) + 1;

    const inserted = await sb
      .from('exam_attempts')
      .insert({
        student_id: input.studentId,
        exam_id: input.examId,
        video_folder_key: input.videoFolderKey,
        attempt_number: nextAttempt,
        answers: input.answers,
        score: input.score,
        total_questions: input.totalQuestions,
        percentage: input.percentage,
        submission_id: submissionId,
      })
      .select('*')
      .single();

    if (!inserted.error && inserted.data) {
      return inserted.data as ExamAttemptRow;
    }
    if (inserted.error?.code === '23505') continue;
    throw mapSupabaseError(inserted.error || {}, 'insert attempt');
  }

  throw new Error('Failed to allocate attempt number after retries');
}

export async function listStudentAttemptsFromSupabase(
  studentId: string,
  examId?: string
): Promise<ExamAttemptRow[]> {
  const sb = getSupabaseAdminClient();
  let query = sb
    .from('exam_attempts')
    .select('*')
    .eq('student_id', studentId)
    .order('submitted_at', { ascending: false })
    .limit(100);

  if (examId) query = query.eq('exam_id', examId);
  const res = await query;
  if (res.error) throw mapSupabaseError(res.error, 'listStudentAttempts');
  return (res.data || []) as ExamAttemptRow[];
}

export async function listAdminAttemptsFromSupabase(filters: {
  examId?: string;
  studentId?: string;
  videoFolderKey?: string;
  limit?: number;
}): Promise<ExamAttemptRow[]> {
  const sb = getSupabaseAdminClient();
  const limit = Math.min(Math.max(filters.limit || 200, 1), 500);
  let query = sb
    .from('exam_attempts')
    .select('*')
    .order('submitted_at', { ascending: false })
    .limit(limit);

  if (filters.examId) query = query.eq('exam_id', filters.examId);
  if (filters.studentId) query = query.eq('student_id', filters.studentId);
  if (filters.videoFolderKey) query = query.eq('video_folder_key', filters.videoFolderKey);

  const res = await query;
  if (res.error) throw mapSupabaseError(res.error, 'listAdminAttempts');
  return (res.data || []) as ExamAttemptRow[];
}
