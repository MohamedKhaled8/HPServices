import React from 'react';
import {
  Eye,
  EyeOff,
  Pencil,
  Trash2,
  Link2,
  Unlink,
  AlertTriangle,
  FileText,
  CheckCircle2,
  BarChart3,
} from 'lucide-react';
import type { ExamIndexEntry } from '../../../modules/exams/domain/types.ts';

interface ExamCardProps {
  exam: ExamIndexEntry;
  busy: boolean;
  onPreview: (exam: ExamIndexEntry) => void;
  onEdit: (exam: ExamIndexEntry) => void;
  onTogglePublish: (exam: ExamIndexEntry) => void;
  onLink: (exam: ExamIndexEntry) => void;
  onUnlink: (exam: ExamIndexEntry) => void;
  onViewResults: (exam: ExamIndexEntry) => void;
  onDelete: (exam: ExamIndexEntry) => void;
}

export const ExamCard: React.FC<ExamCardProps> = ({
  exam,
  busy,
  onPreview,
  onEdit,
  onTogglePublish,
  onLink,
  onUnlink,
  onViewResults,
  onDelete,
}) => {
  return (
    <div className="exams-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: '1 1 240px' }}>
          <div style={{ background: '#fff7ed', color: '#f97316', padding: '10px', borderRadius: '10px', flexShrink: 0 }}>
            <FileText size={20} />
          </div>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: '1rem', color: '#0f172a', wordBreak: 'break-word' }}>{exam.title}</h3>
            <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '3px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {exam.folderCode && <span>{exam.folderCode}</span>}
              <span>• {exam.questionCount} سؤال</span>
              {exam.sourceFileName && <span>• {exam.sourceFileName}</span>}
              {exam.linkedFolderName && (
                <span style={{ color: '#0369a1', fontWeight: 600 }}>• مرتبط بـ: {exam.linkedFolderName}</span>
              )}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {exam.needsReviewCount > 0 && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem', fontWeight: 600, background: '#fef3c7', color: '#92400e', padding: '4px 9px', borderRadius: '999px' }}>
              <AlertTriangle size={13} /> مراجعة ({exam.needsReviewCount})
            </span>
          )}
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '0.75rem',
              fontWeight: 600,
              background: exam.isPublished ? '#d1fae5' : '#f1f5f9',
              color: exam.isPublished ? '#047857' : '#475569',
              padding: '4px 9px',
              borderRadius: '999px',
            }}
          >
            {exam.isPublished ? <CheckCircle2 size={13} /> : <EyeOff size={13} />}
            {exam.isPublished ? 'منشور' : 'مخفي'}
          </span>
        </div>
      </div>

      <div className="exams-card-actions">
        <button type="button" className="frv-btn frv-btn--secondary" disabled={busy} onClick={() => onPreview(exam)}>
          <Eye size={14} /> معاينة
        </button>
        <button type="button" className="frv-btn frv-btn--primary" disabled={busy} onClick={() => onEdit(exam)}>
          <Pencil size={14} /> تعديل
        </button>
        <button type="button" className="frv-btn frv-btn--secondary" disabled={busy} onClick={() => onLink(exam)}>
          <Link2 size={14} /> ربط
        </button>
        {exam.linkedFolderId && (
          <button type="button" className="frv-btn frv-btn--secondary" disabled={busy} onClick={() => onUnlink(exam)}>
            <Unlink size={14} /> فك الربط
          </button>
        )}
        <button type="button" className="frv-btn frv-btn--secondary" disabled={busy} onClick={() => onTogglePublish(exam)}>
          {exam.isPublished ? <EyeOff size={14} /> : <Eye size={14} />}
          {exam.isPublished ? 'إخفاء' : 'نشر'}
        </button>
        <button type="button" className="frv-btn frv-btn--secondary" disabled={busy} onClick={() => onViewResults(exam)}>
          <BarChart3 size={14} /> النتائج
        </button>
        <button
          type="button"
          className="frv-btn frv-btn--secondary"
          disabled={busy}
          onClick={() => onDelete(exam)}
          style={{ color: '#b91c1c', borderColor: '#fecaca' }}
        >
          <Trash2 size={14} /> مسح
        </button>
      </div>
    </div>
  );
};
