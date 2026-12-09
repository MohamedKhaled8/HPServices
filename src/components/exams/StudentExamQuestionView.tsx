import React from 'react';
import { ChevronRight, ChevronLeft, Send, CheckSquare } from 'lucide-react';
import type { StudentExamPayload } from '../../modules/exams/domain/types.ts';

interface StudentExamQuestionViewProps {
  exam: StudentExamPayload;
  currentIdx: number;
  answers: Record<string, string[]>;
  confirmingSubmit: boolean;
  submitting: boolean;
  onSelectIndex: (idx: number) => void;
  onToggleChoice: (questionId: string, choiceId: string, isMultiple: boolean) => void;
  onAskSubmit: () => void;
  onCancelSubmit: () => void;
  onConfirmSubmit: () => void;
}

export const StudentExamQuestionView: React.FC<StudentExamQuestionViewProps> = ({
  exam,
  currentIdx,
  answers,
  confirmingSubmit,
  submitting,
  onSelectIndex,
  onToggleChoice,
  onAskSubmit,
  onCancelSubmit,
  onConfirmSubmit,
}) => {
  const question = exam.questions[currentIdx];
  if (!question) return null;

  const answeredCount = exam.questions.filter((q) => (answers[q.id] || []).length > 0).length;
  const isMultiple = question.type === 'multiple_choice';

  return (
    <>
      <div className="exams-pill-nav">
        {exam.questions.map((q, idx) => {
          const answered = (answers[q.id] || []).length > 0;
          const cls =
            idx === currentIdx
              ? 'exams-pill-btn exams-pill-btn--active'
              : answered
                ? 'exams-pill-btn exams-pill-btn--answered'
                : 'exams-pill-btn';
          return (
            <button key={q.id} type="button" className={cls} onClick={() => onSelectIndex(idx)}>
              {idx + 1}
            </button>
          );
        })}
      </div>

      <div key={question.id} className="exams-question-box">
        <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '6px' }}>
          سؤال {currentIdx + 1} من {exam.questions.length} •{' '}
          {question.type === 'true_false' ? 'صح / غلط' : isMultiple ? 'اختر كل ما ينطبق' : 'اختر إجابة واحدة'}
        </div>
        <div style={{ fontWeight: 700, fontSize: '1.02rem', marginBottom: '12px', color: '#0f172a' }}>
          {question.text}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {question.choices.map((c) => {
            const selected = (answers[question.id] || []).includes(c.id);
            return (
              <label key={c.id} className={`exams-choice-label ${selected ? 'exams-choice-label--selected' : ''}`}>
                <input
                  type={isMultiple ? 'checkbox' : 'radio'}
                  name={`q_${question.id}`}
                  checked={selected}
                  onChange={() => onToggleChoice(question.id, c.id, isMultiple)}
                  style={{ width: '18px', height: '18px' }}
                />
                <span>{c.text}</span>
              </label>
            );
          })}
        </div>
      </div>

      {confirmingSubmit && (
        <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '12px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontWeight: 700, color: '#92400e', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <CheckSquare size={16} /> تأكيد تسليم الاختبار
          </div>
          <div style={{ fontSize: '0.86rem', color: '#78350f' }}>
            أجبت على {answeredCount} من أصل {exam.questions.length} سؤال. هل تريد التسليم والتصحيح الآن؟
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="frv-btn frv-btn--primary" disabled={submitting} onClick={onConfirmSubmit}>
              <Send size={14} /> {submitting ? 'جاري التصحيح والحفظ...' : 'نعم، تسليم الإجابات'}
            </button>
            <button type="button" className="frv-btn frv-btn--secondary" disabled={submitting} onClick={onCancelSubmit}>
              مراجعة الإجابات
            </button>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <button type="button" className="frv-btn frv-btn--secondary" disabled={currentIdx === 0} onClick={() => onSelectIndex(currentIdx - 1)}>
          <ChevronRight size={15} /> السابق
        </button>
        <div style={{ display: 'flex', gap: '8px' }}>
          {currentIdx < exam.questions.length - 1 && (
            <button type="button" className="frv-btn frv-btn--primary" onClick={() => onSelectIndex(currentIdx + 1)}>
              التالي <ChevronLeft size={15} />
            </button>
          )}
          <button type="button" className="frv-btn frv-btn--primary" disabled={submitting} onClick={onAskSubmit}>
            <Send size={15} /> تسليم الاختبار
          </button>
        </div>
      </div>
    </>
  );
};
