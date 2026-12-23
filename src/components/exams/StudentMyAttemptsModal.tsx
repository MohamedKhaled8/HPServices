import React, { useEffect, useState } from 'react';
import { X, Loader2, History } from 'lucide-react';
import type { StudentAttemptSummary } from '../../modules/exams/domain/types.ts';
import { examsApiClient } from '../../modules/exams/infrastructure/examsApiClient.ts';
import '../../styles/ExamsSystem.css';

interface StudentMyAttemptsModalProps {
  onClose: () => void;
}

/** The signed-in student's own exam results. */
export const StudentAttemptsList: React.FC = () => {
  const [attempts, setAttempts] = useState<StudentAttemptSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    examsApiClient
      .getMyAttempts()
      .then((rows) => { if (!cancelled) setAttempts(rows); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'تعذر تحميل نتائجك السابقة'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  return (
    <>
      {loading && <div style={{ display: 'flex', gap: '8px', alignItems: 'center', padding: '16px', color: '#64748b' }}><Loader2 className="animate-spin" size={18} /> جاري تحميل النتائج...</div>}
      {error && <div style={{ color: '#b91c1c', background: '#fee2e2', padding: '10px', borderRadius: '8px', fontSize: '0.88rem' }}>{error}</div>}
      {!loading && !error && attempts.length === 0 && (
        <div style={{ textAlign: 'center', padding: '24px', color: '#64748b', background: '#f8fafc', borderRadius: '10px' }}>
          لم تقم بتسليم أي اختبار بعد.
        </div>
      )}

      {!loading && attempts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {attempts.map((a) => (
            <div key={a.id} style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px', background: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontWeight: 700, color: '#0f172a' }}>{a.examTitle}</div>
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                  محاولة #{a.attemptNumber} • {new Date(a.submittedAt).toLocaleString('ar-EG')}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontWeight: 700 }}>{a.score}/{a.totalQuestions}</span>
                <span style={{ padding: '4px 10px', borderRadius: '999px', fontSize: '0.8rem', fontWeight: 700, background: a.percentage >= 50 ? '#d1fae5' : '#fee2e2', color: a.percentage >= 50 ? '#047857' : '#b91c1c' }}>
                  {a.percentage}%
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
};

export const StudentMyAttemptsModal: React.FC<StudentMyAttemptsModalProps> = ({ onClose }) => {
  return (
    <div className="exams-modal-backdrop" role="dialog" aria-modal="true" aria-label="نتائجي السابقة">
      <div className="exams-modal-panel" style={{ maxWidth: '620px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '10px' }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <History size={20} color="#f97316" /> نتائجي السابقة في الاختبارات
          </h3>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={20} /></button>
        </div>

        <StudentAttemptsList />
      </div>
    </div>
  );
};
