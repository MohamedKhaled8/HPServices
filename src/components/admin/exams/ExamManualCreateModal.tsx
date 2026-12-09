import React, { useState } from 'react';
import { X, PlusCircle, Loader2 } from 'lucide-react';
import type { ExamDocument } from '../../../modules/exams/domain/types.ts';
import { examsApiClient } from '../../../modules/exams/infrastructure/examsApiClient.ts';

interface ExamManualCreateModalProps {
  onClose: () => void;
  onCreated: (exam: ExamDocument) => void;
}

export const ExamManualCreateModal: React.FC<ExamManualCreateModalProps> = ({
  onClose,
  onCreated,
}) => {
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = title.trim();
    if (!clean) {
      setError('يرجى إدخال عنوان الامتحان.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const qId = `q_${Date.now().toString(36)}_0`;
      const created = await examsApiClient.createExam({
        title: clean,
        sourceFileName: '',
        sourceFileType: 'manual',
        originalFileId: '',
        questions: [
          {
            id: qId,
            type: 'single_choice',
            text: '',
            choices: [
              { id: `${qId}_c1`, text: '' },
              { id: `${qId}_c2`, text: '' },
            ],
            correctChoiceIds: [],
          },
        ],
        parseWarnings: [],
        isPublished: false,
      });
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الامتحان');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="exams-modal-backdrop" role="dialog" aria-modal="true" aria-label="إنشاء امتحان يدوي">
      <form className="exams-modal-panel" style={{ maxWidth: '480px' }} onSubmit={handleCreate}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: '1.1rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <PlusCircle size={20} color="#f97316" /> إنشاء امتحان جديد
          </h3>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
            <X size={20} />
          </button>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.9rem', fontWeight: 600 }}>
          عنوان الامتحان
          <input
            type="text"
            className="exams-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="مثال: اختبار الفصل الأول - التكنولوجيا"
            autoFocus
          />
        </label>

        <div style={{ fontSize: '0.82rem', color: '#64748b' }}>
          سيتم إنشاء الامتحان في قاعدة البيانات وفتح محرر الأسئلة مباشرة دون الحاجة لملف خارجي.
        </div>

        {error && <div style={{ color: '#b91c1c', background: '#fee2e2', padding: '10px', borderRadius: '8px', fontSize: '0.86rem' }}>{error}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="frv-btn frv-btn--secondary" onClick={onClose} disabled={saving}>إلغاء</button>
          <button type="submit" className="frv-btn frv-btn--primary" disabled={saving}>
            {saving ? <Loader2 className="animate-spin" size={15} /> : <PlusCircle size={15} />}
            {saving ? 'جاري الإنشاء...' : 'إنشاء وفتح المحرر'}
          </button>
        </div>
      </form>
    </div>
  );
};
