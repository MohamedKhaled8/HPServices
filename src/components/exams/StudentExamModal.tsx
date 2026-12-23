import React, { useCallback, useEffect, useState } from 'react';
import { X, Loader2 } from 'lucide-react';
import type { ExamSubmissionResult, StudentExamPayload } from '../../modules/exams/domain/types.ts';
import { examsApiClient } from '../../modules/exams/infrastructure/examsApiClient.ts';
import { ExamPageModal } from './ExamPageModal.tsx';
import { StudentExamQuestionView } from './StudentExamQuestionView.tsx';
import { StudentExamResultsView } from './StudentExamResultsView.tsx';
import '../../styles/ExamsSystem.css';

interface StudentExamModalProps {
  examId: string;
  onClose: () => void;
}

function makeSubmissionId(): string {
  return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export const StudentExamModal: React.FC<StudentExamModalProps> = ({ examId, onClose }) => {
  const [exam, setExam] = useState<StudentExamPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [confirmingSubmit, setConfirmingSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submissionId, setSubmissionId] = useState(makeSubmissionId);
  const [result, setResult] = useState<ExamSubmissionResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    examsApiClient
      .getForTaking(examId)
      .then((data) => { if (!cancelled) setExam(data); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'تعذر تحميل الامتحان'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [examId]);

  const toggleChoice = (questionId: string, choiceId: string, isMultiple: boolean) => {
    setAnswers((prev) => {
      const current = prev[questionId] || [];
      if (!isMultiple) return { ...prev, [questionId]: [choiceId] };
      return {
        ...prev,
        [questionId]: current.includes(choiceId)
          ? current.filter((id) => id !== choiceId)
          : [...current, choiceId],
      };
    });
  };

  const handleConfirmSubmit = async () => {
    setSubmitting(true);
    setError('');
    try {
      setResult(await examsApiClient.submit(examId, answers, submissionId));
      setConfirmingSubmit(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل إرسال الإجابات');
    } finally {
      setSubmitting(false);
    }
  };

  const savePageResult = useCallback(
    (pageAnswers: Record<string, string[]>, id: string) => examsApiClient.submit(examId, pageAnswers, id),
    [examId]
  );

  const handleRetake = () => {
    setResult(null);
    setAnswers({});
    setCurrentIdx(0);
    setConfirmingSubmit(false);
    setSubmissionId(makeSubmissionId());
  };

  if (exam?.page && exam.pageQuestions) {
    return <ExamPageModal title={exam.title} page={exam.page} questions={exam.pageQuestions} onClose={onClose} onSubmit={savePageResult} />;
  }

  return (
    <div className="exams-modal-backdrop" role="dialog" aria-modal="true" aria-label={exam?.title || 'الاختبار'}>
      <div className="exams-modal-panel" style={{ maxWidth: '700px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '10px' }}>
          <h3 style={{ margin: 0, fontSize: '1.1rem' }}>{exam?.title || 'الاختبار'}</h3>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={20} /></button>
        </div>

        {loading && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '24px', justifyContent: 'center' }}>
            <Loader2 className="animate-spin" size={20} /> جاري تحميل الأسئلة...
          </div>
        )}

        {error && <div style={{ color: '#b91c1c', background: '#fee2e2', padding: '10px', borderRadius: '8px', fontSize: '0.88rem' }}>{error}</div>}

        {result && <StudentExamResultsView result={result} onRetake={handleRetake} onClose={onClose} />}

        {!loading && !result && exam && (
          <StudentExamQuestionView
            exam={exam}
            currentIdx={currentIdx}
            answers={answers}
            confirmingSubmit={confirmingSubmit}
            submitting={submitting}
            onSelectIndex={setCurrentIdx}
            onToggleChoice={toggleChoice}
            onAskSubmit={() => setConfirmingSubmit(true)}
            onCancelSubmit={() => setConfirmingSubmit(false)}
            onConfirmSubmit={handleConfirmSubmit}
          />
        )}
      </div>
    </div>
  );
};
