import React, { useState } from 'react';
import { X, Link2, Unlink } from 'lucide-react';
import type { ExamIndexEntry } from '../../../modules/exams/domain/types.ts';

interface ExamLinkFolderModalProps {
  exam: ExamIndexEntry;
  folders: string[];
  allExams: ExamIndexEntry[];
  onClose: () => void;
  onConfirmLink: (folderId: string | null, folderName: string | null) => Promise<void>;
}

export const ExamLinkFolderModal: React.FC<ExamLinkFolderModalProps> = ({
  exam,
  folders,
  allExams,
  onClose,
  onConfirmLink,
}) => {
  const [selectedFolder, setSelectedFolder] = useState<string>(exam.linkedFolderId || '');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onConfirmLink(selectedFolder || null, selectedFolder || null);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="exams-modal-backdrop" role="dialog" aria-modal="true" aria-label="ربط الامتحان بمجلد فيديو">
      <div className="exams-modal-panel" style={{ maxWidth: '480px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: '1.05rem' }}>ربط الامتحان بمجلد فيديو</h3>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={20} /></button>
        </div>

        <div style={{ fontSize: '0.88rem', color: '#475569' }}>
          الامتحان: <strong>{exam.title}</strong>
        </div>
        <div style={{ fontSize: '0.82rem', color: '#64748b' }}>
          يمكن ربط أكثر من امتحان بنفس مجلد الفيديو وستظهر جميعها للطلاب في قائمة واحدة.
        </div>
        {!exam.isPublished && (
          <div style={{ fontSize: '0.82rem', color: '#92400e', background: '#fef3c7', border: '1px solid #fde68a', padding: '8px 10px', borderRadius: '8px' }}>
            تنبيه: هذا الامتحان «مخفي» حالياً، ولن يظهر زر «ابدأ الاختبار» للطلاب داخل المجلد حتى تضغط على «نشر».
          </div>
        )}

        {folders.length === 0 ? (
          <div style={{ padding: '12px', background: '#f8fafc', borderRadius: '8px', color: '#64748b', fontSize: '0.88rem' }}>
            لا توجد مجلدات فيديو حالياً في قسم المراجعة النهائية.
          </div>
        ) : (
          <select
            value={selectedFolder}
            onChange={(e) => setSelectedFolder(e.target.value)}
            className="exams-input"
          >
            <option value="">-- بدون ربط (إلغاء الربط) --</option>
            {folders.map((folder) => {
              const linkedCount = allExams.filter((e) => e.id !== exam.id && e.linkedFolderId === folder).length;
              return (
                <option key={folder} value={folder}>
                  {folder} {linkedCount > 0 ? `(${linkedCount} امتحانات مرتبطة)` : ''}
                </option>
              );
            })}
          </select>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginTop: '4px' }}>
          {exam.linkedFolderId ? (
            <button
              type="button"
              className="frv-btn frv-btn--secondary"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await onConfirmLink(null, null);
                  onClose();
                } finally {
                  setSaving(false);
                }
              }}
            >
              <Unlink size={14} /> فك الربط
            </button>
          ) : <span />}

          <div style={{ display: 'flex', gap: '8px' }}>
            <button type="button" className="frv-btn frv-btn--secondary" onClick={onClose}>إغلاق</button>
            <button type="button" className="frv-btn frv-btn--primary" disabled={saving} onClick={handleSave}>
              <Link2 size={14} /> حفظ الربط
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
