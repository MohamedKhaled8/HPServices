import React, { useState } from 'react';
import { UploadCloud, X, Loader2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ExamDocument, ExamParseResult } from '../../../modules/exams/domain/types.ts';
import { validateExamForPublish } from '../../../modules/exams/domain/grading.ts';
import { ACCEPTED_EXAM_INPUT, parseExamFile } from '../../../modules/exams/parsers/index.ts';
import { examsApiClient, uploadOriginalExamToDrive } from '../../../modules/exams/infrastructure/examsApiClient.ts';

interface ParsedUploadItem {
  file: File;
  title: string;
  parsed: ExamParseResult;
}

interface ExamUploadModalProps {
  onClose: () => void;
  onCreatedSingle: (exam: ExamDocument) => void;
  onCreatedMultiple: (count: number) => void;
}

export const ExamUploadModal: React.FC<ExamUploadModalProps> = ({
  onClose,
  onCreatedSingle,
  onCreatedMultiple,
}) => {
  const [items, setItems] = useState<ParsedUploadItem[]>([]);
  const [status, setStatus] = useState<'idle' | 'parsing' | 'uploading' | 'error'>('idle');
  const [progressText, setProgressText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const handleFilesPick = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setStatus('parsing');
    setErrorMsg('');
    try {
      const parsedItems: ParsedUploadItem[] = [];
      for (const file of Array.from(fileList)) {
        setProgressText(`جاري استخراج الأسئلة من ${file.name}...`);
        const parsed = await parseExamFile(file);
        parsedItems.push({ file, title: file.name.replace(/\.[^.]+$/, ''), parsed });
      }
      setItems(parsedItems);
      setStatus('idle');
      setProgressText('');
    } catch (err) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : 'تعذر قراءة الملفات المختارة');
    }
  };

  const handleSave = async () => {
    if (items.length === 0) return;
    setStatus('uploading');
    setErrorMsg('');
    try {
      let lastDoc: ExamDocument | null = null;
      for (let i = 0; i < items.length; i += 1) {
        const { file, title, parsed } = items[i];
        setProgressText(`جاري رفع وحفظ (${i + 1}/${items.length}): ${file.name}`);
        const { folderCode, examFolderId } = await examsApiClient.allocateFolder();
        const originalFileId = await uploadOriginalExamToDrive(file, examFolderId);
        const settings = parsed.page ? { page: parsed.page, ...(parsed.pageOnly ? { pageOnly: true } : {}) } : undefined;
        const parseWarnings = [...parsed.warnings, ...(parsed.limitationError ? [parsed.limitationError] : [])];
        lastDoc = await examsApiClient.createExam({
          title: title.trim() || file.name, folderCode, examFolderId,
          sourceFileName: file.name, sourceFileType: file.type || file.name.split('.').pop() || '',
          originalFileId, questions: parsed.questions, parseWarnings,
          isPublished: validateExamForPublish({ title: title.trim() || file.name, questions: parsed.questions, settings }).length === 0,
          ...(settings ? { settings } : {}),
        });
      }
      if (items.length === 1 && lastDoc) onCreatedSingle(lastDoc);
      else onCreatedMultiple(items.length);
    } catch (err) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : 'فشل رفع الملف أو حفظ الامتحان');
    } finally { setProgressText(''); }
  };

  return (
    <div className="exams-modal-backdrop" role="dialog" aria-modal="true" aria-label="رفع ملفات الامتحانات">
      <div className="exams-modal-panel" style={{ maxWidth: '660px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: '1.1rem' }}>رفع ملف أو عدة ملفات امتحانات</h3>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={20} /></button>
        </div>

        <label style={{ border: '2px dashed #cbd5e1', borderRadius: '12px', padding: '18px', textAlign: 'center', cursor: 'pointer', background: '#f8fafc' }}>
          <UploadCloud size={28} color="#f97316" style={{ margin: '0 auto 8px' }} />
          <div style={{ fontSize: '0.9rem', fontWeight: 600 }}>
            {items.length > 0 ? `تم اختيار ${items.length} ملف` : 'اختر ملف أو عدة ملفات (.html, .docx, .doc, .pdf, .xlsx, .xls)'}
          </div>
          <input type="file" multiple accept={ACCEPTED_EXAM_INPUT} hidden onChange={(e) => handleFilesPick(e.target.files)} />
        </label>

        {(status === 'parsing' || status === 'uploading') && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#475569', fontSize: '0.9rem' }}>
            <Loader2 className="animate-spin" size={18} /> {progressText || 'جاري المعالجة...'}
          </div>
        )}

        {items.map((item, idx) => (
          <div key={`${item.file.name}_${idx}`} style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.86rem', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <input
              type="text"
              className="exams-input"
              value={item.title}
              onChange={(e) => setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, title: e.target.value } : it)))}
              placeholder="عنوان الامتحان"
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#0f172a' }}>
              <CheckCircle2 size={14} color="#10b981" />
              <span><strong>{item.file.name}:</strong> {item.parsed.pageOnly ? 'هيظهر بنفس شكل الملف' : `${item.parsed.questions.length} سؤال مستخرج`}</span>
            </div>
            {item.parsed.page && !item.parsed.pageOnly && <div style={{ color: '#047857' }}>هيظهر للطالب بنفس شكل الملف، ودرجته تتسجل في حسابه هو بس.</div>}
            {item.parsed.limitationError && (
              <div style={{ color: '#b45309', display: 'flex', gap: '6px' }}>
                <AlertTriangle size={15} /> <span>{item.parsed.limitationError}</span>
              </div>
            )}
            {item.parsed.warnings.map((w, wIdx) => (
              <div key={wIdx} style={{ color: '#92400e' }}>• {w}</div>
            ))}
            {item.parsed.ambiguousPreviewRows && item.parsed.ambiguousPreviewRows.length > 0 && (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.76rem' }}>
                  <tbody>
                    {item.parsed.ambiguousPreviewRows.map((row, rIdx) => (
                      <tr key={rIdx}>{row.map((cell, cIdx) => <td key={cIdx} style={{ border: '1px solid #cbd5e1', padding: '4px 6px' }}>{cell}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))}

        {errorMsg && <div style={{ color: '#b91c1c', fontSize: '0.88rem' }}>{errorMsg}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="frv-btn frv-btn--secondary" onClick={onClose} disabled={status === 'uploading'}>إلغاء</button>
          <button type="button" className="frv-btn frv-btn--primary" disabled={items.length === 0 || status === 'parsing' || status === 'uploading'} onClick={handleSave}>
            {status === 'uploading' ? 'جاري الرفع والحفظ...' : items.length > 1 ? `حفظ ${items.length} امتحانات` : 'حفظ وفتح المحرر'}
          </button>
        </div>
      </div>
    </div>
  );
};
