import type { ExamParseResult } from '../domain/types.ts';
import { parseHtmlExam } from './htmlExamParser.ts';
import { parseDocxOrDocExam } from './docxExamParser.ts';
import { parseXlsxExam } from './xlsxExamParser.ts';
import { parsePdfExam } from './pdfExamParser.ts';

export const ACCEPTED_EXAM_EXTENSIONS = ['.html', '.htm', '.docx', '.doc', '.pdf', '.xlsx', '.xls'] as const;
export const ACCEPTED_EXAM_INPUT = ACCEPTED_EXAM_EXTENSIONS.join(',');

export async function parseExamFile(file: File): Promise<ExamParseResult> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return parseHtmlExam(file);
  }
  if (lower.endsWith('.docx') || lower.endsWith('.doc')) {
    return parseDocxOrDocExam(file);
  }
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    return parseXlsxExam(file);
  }
  if (lower.endsWith('.pdf')) {
    return parsePdfExam(file);
  }

  return {
    questions: [],
    warnings: [],
    limitationError: `صيغة الملف غير مدعومة: ${file.name}`,
  };
}
