import * as XLSX from 'xlsx';
import type { ExamChoice, ExamParseResult, ExamQuestion, ExamQuestionType } from '../domain/types.ts';

function makeId(prefix: string, idx: number): string {
  return `${prefix}_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
}

function findColumnIndex(headers: string[], patterns: RegExp[]): number {
  return headers.findIndex((h) => patterns.some((p) => p.test(h)));
}

function parseAnswerIndices(rawAnswer: string, choices: ExamChoice[]): string[] {
  if (!rawAnswer.trim()) return [];
  const tokens = rawAnswer.split(/[,،/&|]+/).map((t) => t.trim()).filter(Boolean);
  const matched = new Set<string>();
  const arabicMap: Record<string, number> = { أ: 0, ا: 0, ب: 1, ج: 2, د: 3, ه: 4, و: 5 };

  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low in arabicMap && arabicMap[low] < choices.length) {
      matched.add(choices[arabicMap[low]].id);
      continue;
    }
    if (/^[a-h]$/.test(low)) {
      const idx = low.charCodeAt(0) - 97;
      if (idx < choices.length) {
        matched.add(choices[idx].id);
        continue;
      }
    }
    const num = Number(low);
    if (Number.isInteger(num) && num >= 1 && num <= choices.length) {
      matched.add(choices[num - 1].id);
      continue;
    }
    const byText = choices.find((c) => c.text.trim().toLowerCase() === low);
    if (byText) matched.add(byText.id);
  }
  return Array.from(matched);
}

export async function parseXlsxExam(file: File): Promise<ExamParseResult> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    return { questions: [], warnings: ['ملف Excel لا يحتوي على أي أوراق عمل.'] };
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
    .map((r) => (Array.isArray(r) ? r.map((cell) => String(cell ?? '').trim()) : []))
    .filter((r) => r.some(Boolean));

  if (rows.length < 2) {
    return {
      questions: [],
      warnings: ['الورقة فارغة أو تحتوي على صف واحد فقط.'],
      ambiguousPreviewRows: rows.slice(0, 10),
    };
  }

  const headers = rows[0].map((h) => h.toLowerCase());
  const qCol = findColumnIndex(headers, [/سؤال|question|السؤال|نص/i]);
  const ansCol = findColumnIndex(headers, [/إجابة|اجابة|answer|correct|الحل/i]);
  const typeCol = findColumnIndex(headers, [/نوع|type/i]);

  if (qCol === -1) {
    return {
      questions: [],
      warnings: [
        'بنية ملف Excel غير واضحة (لم يتم العثور على عمود "السؤال"). راجع المعاينة أدناه أو أضف الأسئلة يدوياً.',
      ],
      ambiguousPreviewRows: rows.slice(0, 12),
    };
  }

  const choiceCols = headers
    .map((h, idx) => ({ h, idx }))
    .filter(({ idx }) => idx !== qCol && idx !== ansCol && idx !== typeCol);

  const questions: ExamQuestion[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    const qText = row[qCol]?.trim();
    if (!qText) continue;

    const choices: ExamChoice[] = choiceCols
      .map(({ idx }) => row[idx]?.trim() || '')
      .filter(Boolean)
      .map((text, cIdx) => ({ id: makeId(`xc${r}`, cIdx), text }));

    const rawAns = ansCol >= 0 ? row[ansCol] || '' : '';
    const correctChoiceIds = parseAnswerIndices(rawAns, choices);

    let type: ExamQuestionType = 'single_choice';
    const rawType = typeCol >= 0 ? (row[typeCol] || '').toLowerCase() : '';
    if (
      /true|false|صح|خطأ|غلط/.test(rawType) ||
      (choices.length === 2 && /^(?:صح|true)$/i.test(choices[0].text))
    ) {
      type = 'true_false';
    } else if (/multi|متعدد/.test(rawType) || correctChoiceIds.length > 1) {
      type = 'multiple_choice';
    }

    const needsReview = choices.length < 2 || correctChoiceIds.length === 0;
    questions.push({
      id: makeId('xq', r),
      type,
      text: qText,
      choices,
      correctChoiceIds,
      needsReview,
      reviewReason: needsReview ? 'صف Excel يحتاج مراجعة (اختيارات أو إجابة ناقصة)' : undefined,
    });
  }

  const reviewCount = questions.filter((q) => q.needsReview).length;
  return {
    questions,
    warnings:
      reviewCount > 0
        ? [`تم استخراج ${questions.length} سؤال من Excel، ويوجد ${reviewCount} يحتاج مراجعة.`]
        : [],
  };
}
