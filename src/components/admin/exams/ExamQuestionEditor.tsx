import React from 'react';
import { ArrowUp, ArrowDown, Trash2, Plus, AlertTriangle } from 'lucide-react';
import type { ExamQuestion, ExamQuestionType } from '../../../modules/exams/domain/types.ts';

interface ExamQuestionEditorProps {
  question: ExamQuestion;
  index: number;
  total: number;
  onChange: (updated: ExamQuestion) => void;
  onMove: (dir: 'up' | 'down') => void;
  onDelete: () => void;
}

export const ExamQuestionEditor: React.FC<ExamQuestionEditorProps> = ({
  question,
  index,
  total,
  onChange,
  onMove,
  onDelete,
}) => {
  const handleTypeChange = (type: ExamQuestionType) => {
    let choices = question.choices;
    let correctChoiceIds = question.correctChoiceIds;
    if (type === 'true_false') {
      choices = [
        { id: `${question.id}_t`, text: 'صح' },
        { id: `${question.id}_f`, text: 'غلط' },
      ];
      correctChoiceIds = correctChoiceIds.filter((id) => choices.some((c) => c.id === id)).slice(0, 1);
    } else if (type === 'single_choice' && correctChoiceIds.length > 1) {
      correctChoiceIds = [correctChoiceIds[0]];
    }
    onChange({ ...question, type, choices, correctChoiceIds, needsReview: false, reviewReason: undefined });
  };

  const toggleCorrect = (choiceId: string) => {
    const next =
      question.type === 'multiple_choice'
        ? question.correctChoiceIds.includes(choiceId)
          ? question.correctChoiceIds.filter((id) => id !== choiceId)
          : [...question.correctChoiceIds, choiceId]
        : [choiceId];
    onChange({ ...question, correctChoiceIds: next, needsReview: next.length === 0 });
  };

  const addChoice = () => {
    const newId = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    onChange({ ...question, choices: [...question.choices, { id: newId, text: '' }] });
  };

  return (
    <div style={{ background: '#fff', border: question.needsReview ? '1.5px solid #f59e0b' : '1px solid #e2e8f0', borderRadius: '14px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <strong style={{ fontSize: '0.92rem' }}>سؤال {index + 1}</strong>
          <select
            value={question.type}
            onChange={(e) => handleTypeChange(e.target.value as ExamQuestionType)}
            style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.82rem' }}
          >
            <option value="true_false">صح / غلط (Checkbox)</option>
            <option value="single_choice">اختيار واحد (Choice)</option>
            <option value="multiple_choice">اختيار متعدد (Multi Choice)</option>
          </select>
          {question.needsReview && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem', color: '#b45309', background: '#fef3c7', padding: '2px 8px', borderRadius: '999px' }}>
              <AlertTriangle size={12} /> {question.reviewReason || 'يحتاج مراجعة'}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: '4px' }}>
          <button type="button" className="frv-btn frv-btn--secondary" disabled={index === 0} onClick={() => onMove('up')} title="أعلى"><ArrowUp size={14} /></button>
          <button type="button" className="frv-btn frv-btn--secondary" disabled={index === total - 1} onClick={() => onMove('down')} title="أسفل"><ArrowDown size={14} /></button>
          <button type="button" className="frv-btn frv-btn--secondary" onClick={onDelete} style={{ color: '#b91c1c' }} title="حذف"><Trash2 size={14} /></button>
        </div>
      </div>

      <textarea
        value={question.text}
        onChange={(e) => onChange({ ...question, text: e.target.value })}
        rows={2}
        placeholder="نص السؤال..."
        className="exams-input"
        style={{ resize: 'vertical' }}
      />

      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {question.choices.map((choice, cIdx) => {
          const isCorrect = question.correctChoiceIds.includes(choice.id);
          return (
            <div key={choice.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type={question.type === 'multiple_choice' ? 'checkbox' : 'radio'}
                name={`correct_${question.id}`}
                checked={isCorrect}
                onChange={() => toggleCorrect(choice.id)}
                title="تحديد كإجابة صحيحة"
                style={{ width: '18px', height: '18px', cursor: 'pointer' }}
              />
              <input
                type="text"
                value={choice.text}
                disabled={question.type === 'true_false'}
                onChange={(e) => {
                  const choices = question.choices.map((c) => (c.id === choice.id ? { ...c, text: e.target.value } : c));
                  onChange({ ...question, choices });
                }}
                placeholder={`اختيار ${cIdx + 1}`}
                className="exams-input"
                style={{ flex: 1, padding: '7px 10px', border: isCorrect ? '1.5px solid #10b981' : '1px solid #cbd5e1' }}
              />
              {question.type !== 'true_false' && (
                <button
                  type="button"
                  onClick={() => onChange({
                    ...question,
                    choices: question.choices.filter((c) => c.id !== choice.id),
                    correctChoiceIds: question.correctChoiceIds.filter((id) => id !== choice.id),
                  })}
                  style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '6px' }}
                  title="حذف الاختيار"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          );
        })}
        {question.type !== 'true_false' && (
          <button type="button" className="frv-btn frv-btn--secondary" onClick={addChoice} style={{ alignSelf: 'flex-start', fontSize: '0.8rem' }}>
            <Plus size={13} /> إضافة اختيار
          </button>
        )}
      </div>
    </div>
  );
};
