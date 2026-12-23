import React from 'react';
import { X, CheckCircle2 } from 'lucide-react';
import { ExamPageModal } from '../../exams/ExamPageModal.tsx';
import type { ExamDocument } from '../../../modules/exams/domain/types.ts';

interface ExamPreviewModalProps {
  exam: ExamDocument;
  onClose: () => void;
}

export const ExamPreviewModal: React.FC<ExamPreviewModalProps> = ({ exam, onClose }) => {
  if (exam.settings?.page) {
    return <ExamPageModal title={exam.title} page={exam.settings.page} questions={exam.questions} onClose={onClose} />;
  }

  return (
    <div className="exams-modal-backdrop" role="dialog" aria-modal="true" aria-label="معاينة الامتحان">
      <div className="exams-modal-panel" style={{ maxWidth: '680px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '10px' }}>
          <div>
            <h3 style={{ margin: 0 }}>{exam.title}</h3>
            <span style={{ fontSize: '0.8rem', color: '#64748b' }}>معاينة الإدارة ({exam.questions.length} سؤال)</span>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={20} /></button>
        </div>

        {exam.questions.map((q, idx) => (
          <div key={q.id} style={{ padding: '12px', borderRadius: '10px', border: '1px solid #e2e8f0', background: '#f8fafc' }}>
            <div style={{ fontWeight: 600, marginBottom: '8px' }}>{idx + 1}. {q.text}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {q.choices.map((c) => {
                const isCorrect = q.correctChoiceIds.includes(c.id);
                return (
                  <div
                    key={c.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      background: isCorrect ? '#d1fae5' : '#fff',
                      border: isCorrect ? '1px solid #10b981' : '1px solid #e2e8f0',
                      fontSize: '0.88rem',
                    }}
                  >
                    {isCorrect && <CheckCircle2 size={14} color="#047857" />}
                    <span>{c.text}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
