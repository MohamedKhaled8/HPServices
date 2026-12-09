import React from 'react';
import { CheckCircle2, XCircle, RotateCcw } from 'lucide-react';
import type { ExamSubmissionResult } from '../../modules/exams/domain/types.ts';

interface StudentExamResultsViewProps {
  result: ExamSubmissionResult;
  onRetake: () => void;
  onClose: () => void;
}

export const StudentExamResultsView: React.FC<StudentExamResultsViewProps> = ({
  result,
  onRetake,
  onClose,
}) => {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ textAlign: 'center', padding: '18px', background: '#f8fafc', borderRadius: '14px', border: '1px solid #e2e8f0' }}>
        <CheckCircle2 size={40} color="#10b981" style={{ margin: '0 auto 8px' }} />
        <h2 style={{ margin: '0 0 4px', fontSize: '1.7rem', color: '#0f172a' }}>
          {result.score}/{result.total}
        </h2>
        <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#047857', marginBottom: '8px' }}>
          {result.percentage}%
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '0.84rem', color: '#475569' }}>
          <span style={{ color: '#047857', fontWeight: 600 }}>صحيح: {result.correctCount}</span>
          <span style={{ color: '#b91c1c', fontWeight: 600 }}>خطأ: {result.incorrectCount}</span>
          {result.attemptNumber && <span>محاولة #{result.attemptNumber}</span>}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {result.results.map((item, idx) => (
          <div
            key={item.questionId}
            style={{
              padding: '12px',
              borderRadius: '12px',
              border: item.isCorrect ? '1px solid #86efac' : '1px solid #fecaca',
              background: item.isCorrect ? '#f0fdf4' : '#fef2f2',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
              <strong style={{ fontSize: '0.94rem', color: '#0f172a' }}>
                {idx + 1}. {item.questionText}
              </strong>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', fontWeight: 700, color: item.isCorrect ? '#047857' : '#b91c1c', flexShrink: 0 }}>
                {item.isCorrect ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                {item.isCorrect ? 'إجابة صحيحة' : item.answered ? 'إجابة خاطئة' : 'غير مجاب'}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.85rem' }}>
              {item.choices.map((c) => {
                const picked = item.selectedChoiceIds.includes(c.id);
                const isRight = item.correctChoiceIds.includes(c.id);
                return (
                  <div
                    key={c.id}
                    style={{
                      padding: '6px 10px',
                      borderRadius: '8px',
                      background: isRight ? '#dcfce7' : picked ? '#fee2e2' : '#ffffff',
                      border: isRight ? '1px solid #22c55e' : picked ? '1px solid #ef4444' : '1px solid #e2e8f0',
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '8px',
                    }}
                  >
                    <span>{c.text}</span>
                    <span style={{ fontSize: '0.74rem', fontWeight: 600 }}>
                      {isRight && picked ? 'إجابتك (صحيحة)' : isRight ? 'الإجابة الصحيحة' : picked ? 'إجابتك' : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
        <button type="button" className="frv-btn frv-btn--secondary" onClick={onRetake}>
          <RotateCcw size={14} /> إعادة المحاولة
        </button>
        <button type="button" className="frv-btn frv-btn--primary" onClick={onClose}>
          إغلاق
        </button>
      </div>
    </div>
  );
};
