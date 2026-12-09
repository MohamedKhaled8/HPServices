import React, { useCallback, useEffect, useState } from 'react';
import { FileQuestion, UploadCloud, PlusCircle, Loader2, RefreshCw, BarChart3 } from 'lucide-react';
import type { ExamDocument, ExamIndexEntry } from '../../../modules/exams/domain/types.ts';
import { examsApiClient } from '../../../modules/exams/infrastructure/examsApiClient.ts';
import { useFinalReviewVideos } from '../../../modules/finalReviewVideos/application/useFinalReviewVideos.ts';
import { FINAL_REVIEW_SERVICE_ID } from '../../../modules/finalReviewVideos/domain/constants.ts';
import { ExamCard } from './ExamCard.tsx';
import { ExamUploadModal } from './ExamUploadModal.tsx';
import { ExamManualCreateModal } from './ExamManualCreateModal.tsx';
import { ExamEditor } from './ExamEditor.tsx';
import { ExamLinkFolderModal } from './ExamLinkFolderModal.tsx';
import { ExamPreviewModal } from './ExamPreviewModal.tsx';
import { ExamAttemptsAdminModal } from './ExamAttemptsAdminModal.tsx';
import '../../../styles/FinalReviewVideos.css';
import '../../../styles/ExamsSystem.css';

interface ExamsTabProps {
  showAlert: (title: string, message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
  showConfirm: (title: string, message: string, onConfirm: () => void) => void;
}

const ExamsTab: React.FC<ExamsTabProps> = ({ showAlert, showConfirm }) => {
  const [exams, setExams] = useState<ExamIndexEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [resultsExamId, setResultsExamId] = useState<string | null>(null);
  const [editingExam, setEditingExam] = useState<ExamDocument | null>(null);
  const [previewExam, setPreviewExam] = useState<ExamDocument | null>(null);
  const [linkingExam, setLinkingExam] = useState<ExamIndexEntry | null>(null);

  const { folders } = useFinalReviewVideos({ serviceId: FINAL_REVIEW_SERVICE_ID, includeUnpublished: true });

  const loadExams = useCallback(async () => {
    setLoading(true);
    try {
      const data = await examsApiClient.listAdmin();
      setExams(data.exams);
    } catch (err) {
      showAlert('خطأ', err instanceof Error ? err.message : 'تعذر تحميل الامتحانات', 'error');
    } finally { setLoading(false); }
  }, [showAlert]);

  useEffect(() => { loadExams(); }, [loadExams]);

  const withBusy = async (fn: () => Promise<void>, fallbackMsg: string) => {
    setBusy(true);
    try { await fn(); } catch (err) { showAlert('خطأ', err instanceof Error ? err.message : fallbackMsg, 'error'); } finally { setBusy(false); }
  };

  const handleTogglePublish = (entry: ExamIndexEntry) => withBusy(async () => { await examsApiClient.updateExam(entry.id, { isPublished: !entry.isPublished }); await loadExams(); }, 'تعذر تغيير حالة النشر');
  const handleUnlink = (entry: ExamIndexEntry) => withBusy(async () => { setExams(await examsApiClient.linkFolder(entry.id, null, null)); showAlert('تم فك الربط', `تم فك ربط «${entry.title}» من المجلد.`, 'success'); }, 'تعذر فك الربط');
  const handleDelete = (entry: ExamIndexEntry) => {
    showConfirm('مسح الامتحان', `هل أنت متأكد من مسح «${entry.title}» نهائياً؟`, () =>
      withBusy(async () => { setExams(await examsApiClient.deleteExam(entry.id)); showAlert('تم المسح', 'تم مسح الامتحان بنجاح.', 'success'); }, 'تعذر مسح الامتحان')
    );
  };

  return (
    <div className="admin-content exams-shell">
      <div className="exams-header-bar">
        <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1.2rem' }}>
          <FileQuestion size={22} color="#f97316" /> إضافة امتحان وإدارة الاختبارات
        </h2>
        {!editingExam && (
          <div className="exams-header-actions">
            <button type="button" className="frv-btn frv-btn--secondary" disabled={loading} onClick={loadExams}><RefreshCw size={15} /> تحديث</button>
            <button type="button" className="frv-btn frv-btn--secondary" onClick={() => setResultsExamId('')}><BarChart3 size={15} /> نتائج الطلاب</button>
            <button type="button" className="frv-btn frv-btn--secondary" onClick={() => setManualOpen(true)}><PlusCircle size={15} /> إنشاء امتحان</button>
            <button type="button" className="frv-btn frv-btn--primary" onClick={() => setUploadOpen(true)}><UploadCloud size={15} /> رفع امتحان</button>
          </div>
        )}
      </div>

      {editingExam ? (
        <ExamEditor exam={editingExam} onBack={() => { setEditingExam(null); loadExams(); }} onSaved={(u) => { setEditingExam(u); showAlert('تم الحفظ', 'تم حفظ الامتحان بنجاح.', 'success'); }} onPreview={setPreviewExam} />
      ) : loading ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#64748b' }}><Loader2 className="animate-spin" size={18} /> جاري تحميل الامتحانات...</div>
      ) : exams.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '40px', background: '#fff', borderRadius: '14px', border: '1px solid #e2e8f0', color: '#64748b' }}>
          لا توجد امتحانات بعد. اضغط «إنشاء امتحان» أو «رفع امتحان» للبدء.
        </div>
      ) : (
        <div style={{ display: 'grid', gap: '12px' }}>
          {exams.map((exam) => (
            <ExamCard
              key={exam.id}
              exam={exam}
              busy={busy}
              onPreview={(e) => withBusy(async () => setPreviewExam(await examsApiClient.getAdminExam(e.id)), 'تعذر تحميل المعاينة')}
              onEdit={(e) => withBusy(async () => setEditingExam(await examsApiClient.getAdminExam(e.id)), 'تعذر فتح المحرر')}
              onTogglePublish={handleTogglePublish}
              onLink={setLinkingExam}
              onUnlink={handleUnlink}
              onViewResults={(e) => setResultsExamId(e.id)}
              onDelete={handleDelete}
            />
          ))}
        </div>
      )}

      {manualOpen && <ExamManualCreateModal onClose={() => setManualOpen(false)} onCreated={(c) => { setManualOpen(false); setEditingExam(c); loadExams(); }} />}
      {uploadOpen && (
        <ExamUploadModal
          onClose={() => setUploadOpen(false)}
          onCreatedSingle={(c) => { setUploadOpen(false); setEditingExam(c); loadExams(); }}
          onCreatedMultiple={(n) => { setUploadOpen(false); showAlert('تم الرفع', `تم حفظ ${n} امتحانات بنجاح.`, 'success'); loadExams(); }}
        />
      )}
      {linkingExam && <ExamLinkFolderModal exam={linkingExam} folders={folders} allExams={exams} onClose={() => setLinkingExam(null)} onConfirmLink={async (fId, fName) => setExams(await examsApiClient.linkFolder(linkingExam.id, fId, fName))} />}
      {previewExam && <ExamPreviewModal exam={previewExam} onClose={() => setPreviewExam(null)} />}
      {resultsExamId !== null && <ExamAttemptsAdminModal exams={exams} initialExamId={resultsExamId} onClose={() => setResultsExamId(null)} />}
    </div>
  );
};

export default ExamsTab;
