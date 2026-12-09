import JSZip from 'jszip';
import type { ExamParseResult } from '../domain/types.ts';
import { parseHtmlExam } from './htmlExamParser.ts';
import { parseQuestionsFromText } from './questionHeuristics.ts';

function extractParagraphText(pEl: Element): string {
  const runs = Array.from(pEl.getElementsByTagName('w:r'));
  if (runs.length === 0) return (pEl.textContent || '').trim();

  let combined = '';
  let hasHighlight = false;
  for (const run of runs) {
    const tEls = Array.from(run.getElementsByTagName('w:t'));
    const text = tEls.map((t) => t.textContent || '').join('');
    if (!text) continue;
    const rPr = run.getElementsByTagName('w:rPr')[0];
    if (rPr?.getElementsByTagName('w:highlight')[0]) hasHighlight = true;
    combined += text;
  }

  const trimmed = combined.trim();
  if (!trimmed) return '';
  return hasHighlight && !trimmed.endsWith('*') ? `${trimmed} *` : trimmed;
}

export async function parseDocxOrDocExam(file: File): Promise<ExamParseResult> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const isZip = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;

  if (!isZip) {
    const headText = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 512)).trimStart();
    if (/^(?:<!doctype\s+html|<html|<meta|<body)/i.test(headText)) {
      const htmlResult = await parseHtmlExam(file);
      return {
        ...htmlResult,
        warnings: ['ملف .doc بصيغة HTML — تم استخراج الأسئلة من البنية.', ...htmlResult.warnings],
      };
    }
    return {
      questions: [],
      warnings: ['ملف .doc الثنائي القديم (Word 97-2003) لا يدعم الاستخراج التلقائي الموثوق في المتصفح.'],
      limitationError:
        'تم حفظ الملف الأصلي (.doc) في Google Drive، لكن صيغة Word الثنائية القديمة لا يمكن تحويلها أو استخراجها تلقائياً بدقة. يرجى حفظه بصيغة .docx أو إضافة الأسئلة يدوياً.',
    };
  }

  const zip = await JSZip.loadAsync(buffer);
  const docXmlFile = zip.file('word/document.xml');
  if (!docXmlFile) {
    return {
      questions: [],
      warnings: ['تعذر قراءة word/document.xml داخل ملف Word.'],
      limitationError: 'بنية ملف .docx غير صالحة أو تالفة.',
    };
  }

  const xmlText = await docXmlFile.async('text');
  const xmlDoc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const lines = Array.from(xmlDoc.getElementsByTagName('w:p'))
    .map((p) => extractParagraphText(p))
    .filter(Boolean);

  return parseQuestionsFromText(lines.join('\n'));
}
