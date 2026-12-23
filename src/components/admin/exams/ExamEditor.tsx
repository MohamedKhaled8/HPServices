import React, { useState } from 'react';
import { ArrowRight, Plus, Save, Shuffle, Eye, Loader2 } from 'lucide-react';
import type { ExamDocument, ExamQuestion } from '../../../modules/exams/domain/types.ts';
import { validateExamForPublish } from '../../../modules/exams/domain/grading.ts';
import { moveQuestion, shuffleQuestions } from '../../../modules/exams/domain/shuffle.ts';
import { examsApiClient } from '../../../modules/exams/infrastructure/examsApiClient.ts';
import { ExamQuestionEditor } from './ExamQuestionEditor.tsx';

interface ExamEditorProps {
  exam: ExamDocument;
  onBack: () => void;
  onSaved: (updated: ExamDocument) => void;
  onPreview: (exam: ExamDocument) => void;
}

export const ExamEditor: React.FC<ExamEditorProps> = ({ exam, onBack, onSaved, onPreview }) => {
  const [title, setTitle] = useState(exam.title);
  const [questions, setQuestions] = useState<ExamQuestion[]>(exam.questions);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pageOnly = Boolean(exam.settings?.page && exam.settings.pageOnly);

  const persist = async (nextTitle: string, nextQuestions: ExamQuestion[]) => {
    if (!nextTitle.trim()) {
      setError('يجب إدخال عنوان للامتحان.');
      return;
    }
    const issues = validateExamForPublish({ title: nextTitle, questions: nextQuestions, settings: exam.settings });
    if (exam.isPublished) {
      if (issues.length > 0) {
        setError(issues[0]);
        return;
      }
    }
    // An exam that could not be published before, because it was incomplete, is published once it is complete.
    // A complete exam that is hidden was hidden on purpose, and stays hidden.
    const nowComplete = !exam.isPublished && issues.length === 0 && validateExamForPublish(exam).length > 0;
    setSaving(true);
    setError('');
    try {
      const updated = await examsApiClient.updateExam(
        exam.id,
        { title: nextTitle.trim(), questions: nextQuestions, ...(nowComplete ? { isPublished: true } : {}) },
        exam.updatedAt
      );
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل حفظ التعديلات');
    } finally {
      setSaving(false);
    }
  };

  const handleShuffle = async () => {
    const shuffled = shuffleQuestions(questions);
    setQuestions(shuffled);
    await persist(title, shuffled);
  };

  const addNewQuestion = () => {
    const qId = `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    setQuestions((prev) => [
      ...prev,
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
    ]);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', background: '#fff', padding: '14px', borderRadius: '14px', border: '1px solid #e2e8f0' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 260px', minWidth: 0 }}>
          <button type="button" className="frv-btn frv-btn--secondary" onClick={onBack}>
            <ArrowRight size={15} /> رجوع
          </button>
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className="exams-input" style={{ fontWeight: 600 }} />
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {!pageOnly && (
            <button type="button" className="frv-btn frv-btn--secondary" disabled={saving || questions.length < 2} onClick={handleShuffle}>
              <Shuffle size={15} /> تغيير ترتيب الأسئلة
            </button>
          )}
          <button type="button" className="frv-btn frv-btn--secondary" onClick={() => onPreview({ ...exam, title, questions })}>
            <Eye size={15} /> معاينة
          </button>
          {!pageOnly && (
            <button type="button" className="frv-btn frv-btn--secondary" onClick={addNewQuestion}>
              <Plus size={15} /> إضافة سؤال
            </button>
          )}
          <button type="button" className="frv-btn frv-btn--primary" disabled={saving} onClick={() => persist(title, questions)}>
            {saving ? <Loader2 className="animate-spin" size={15} /> : <Save size={15} />} حفظ التعديلات
          </button>
        </div>
      </div>

      {error && <div style={{ color: '#b91c1c', background: '#fee2e2', padding: '10px 14px', borderRadius: '10px' }}>{error}</div>}

      {exam.parseWarnings.length > 0 && (
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', padding: '10px 14px', borderRadius: '10px', fontSize: '0.85rem' }}>
          {exam.parseWarnings.map((w, i) => <div key={i}>• {w}</div>)}
        </div>
      )}

      {questions.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '32px', background: '#fff', borderRadius: '12px', border: '1px solid #e2e8f0', color: '#64748b' }}>
          {pageOnly
            ? 'الامتحان ده بيظهر للطالب بنفس شكل الملف. لو عايز تعدل سؤال، عدله في الملف نفسه وارفعه تاني.'
            : 'لا توجد أسئلة بعد. اضغط «إضافة سؤال» لبدء إنشاء الأسئلة.'}
        </div>
      ) : (
        questions.map((q, idx) => (
          <ExamQuestionEditor
            key={q.id}
            question={q}
            index={idx}
            total={questions.length}
            onChange={(updated) => setQuestions((prev) => prev.map((item) => (item.id === q.id ? updated : item)))}
            onMove={(dir) => setQuestions((prev) => moveQuestion(prev, idx, dir))}
            onDelete={() => setQuestions((prev) => prev.filter((item) => item.id !== q.id))}
          />
        ))
      )}
    </div>
  );
};
