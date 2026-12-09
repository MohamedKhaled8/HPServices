import type { ExamParseResult } from '../domain/types.ts';
import { parseQuestionsFromText } from './questionHeuristics.ts';

async function runOcrOnPdfPages(pdf: any): Promise<{ text: string; warnings: string[] }> {
  const warnings: string[] = [];
  const pageTexts: string[] = [];

  try {
    const tesseract = await import('tesseract.js');
    const maxPages = Math.min(pdf.numPages, 10);
    if (pdf.numPages > 10) {
      warnings.push(`تم تشغيل OCR على أول 10 صفحات فقط من أصل ${pdf.numPages} لتجنب بطء المتصفح.`);
    }

    const worker = await tesseract.createWorker('ara+eng');
    try {
      for (let i = 1; i <= maxPages; i += 1) {
        const page = await pdf.getPage(i);
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;

        await page.render({ canvasContext: ctx, viewport }).promise;
        const { data } = await worker.recognize(canvas);
        if (data?.text) pageTexts.push(data.text);
      }
    } finally {
      await worker.terminate();
    }
    warnings.push('ملف PDF ممسوح ضوئياً — تم استخدام OCR، يرجى مراجعة جميع الأسئلة المستخرجة بعناية.');
  } catch (err) {
    warnings.push(
      `تعذر تشغيل OCR على الصفحات الممسوحة ضوئياً (${err instanceof Error ? err.message : 'خطأ غير معروف'}).`
    );
  }

  return { text: pageTexts.join('\n'), warnings };
}

export async function parsePdfExam(file: File): Promise<ExamParseResult> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: buffer }).promise;

  const textChunks: string[] = [];
  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const lines = content.items
      .map((item: any) => (typeof item?.str === 'string' ? item.str : ''))
      .filter(Boolean);
    textChunks.push(lines.join(' '));
  }

  let combinedText = textChunks.join('\n').trim();
  const extraWarnings: string[] = [];

  if (combinedText.replace(/\s+/g, '').length < 30 && typeof document !== 'undefined') {
    const ocr = await runOcrOnPdfPages(pdf);
    combinedText = ocr.text.trim();
    extraWarnings.push(...ocr.warnings);
  }

  if (!combinedText) {
    return {
      questions: [],
      warnings: [...extraWarnings, 'لم يتم استخراج نص قابل للقراءة من ملف PDF.'],
      limitationError: 'تعذر استخراج النص من PDF. تم حفظ الملف الأصلي ويمكنك إضافة الأسئلة يدوياً.',
    };
  }

  const parsed = parseQuestionsFromText(combinedText);
  return {
    questions: parsed.questions,
    warnings: [...extraWarnings, ...parsed.warnings],
  };
}
