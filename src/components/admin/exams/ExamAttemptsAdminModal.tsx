import React, { useEffect, useMemo, useState } from 'react';
import { X, Loader2, Search, BarChart3 } from 'lucide-react';
import type { AdminAttemptRecord, ExamIndexEntry } from '../../../modules/exams/domain/types.ts';
import { examsApiClient } from '../../../modules/exams/infrastructure/examsApiClient.ts';

interface ExamAttemptsAdminModalProps {
  exams: ExamIndexEntry[];
  initialExamId?: string;
  onClose: () => void;
}

export const ExamAttemptsAdminModal: React.FC<ExamAttemptsAdminModalProps> = ({
  exams,
  initialExamId = '',
  onClose,
}) => {
  const [selectedExamId, setSelectedExamId] = useState(initialExamId);
  const [query, setQuery] = useState('');
  const [attempts, setAttempts] = useState<AdminAttemptRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    examsApiClient
      .listAdminAttempts(selectedExamId ? { examId: selectedExamId } : undefined)
      .then((rows) => { if (!cancelled) setAttempts(rows); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'تعذر تحميل النتائج'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedExamId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return attempts;
    return attempts.filter((a) =>
      [a.studentName, a.studentEmail, a.studentId, a.examTitle, a.videoFolderKey || '']
        .some((v) => v.toLowerCase().includes(q))
    );
  }, [attempts, query]);

  return (
    <div className="exams-modal-backdrop" role="dialog" aria-modal="true" aria-label="نتائج الطلاب">
      <div className="exams-modal-panel" style={{ maxWidth: '820px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '10px' }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <BarChart3 size={20} color="#f97316" /> نتائج ومحاولات الطلاب (Supabase)
          </h3>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={20} /></button>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <select value={selectedExamId} onChange={(e) => setSelectedExamId(e.target.value)} className="exams-input" style={{ flex: '1 1 200px' }}>
            <option value="">جميع الامتحانات</option>
            {exams.map((ex) => <option key={ex.id} value={ex.id}>{ex.title}</option>)}
          </select>
          <div style={{ position: 'relative', flex: '1 1 220px' }}>
            <Search size={15} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="بحث بالطالب أو المجلد..."
              className="exams-input"
              style={{ paddingRight: '32px' }}
            />
          </div>
        </div>

        {loading && <div style={{ display: 'flex', gap: '8px', alignItems: 'center', color: '#64748b', padding: '16px' }}><Loader2 className="animate-spin" size={18} /> جاري تحميل النتائج...</div>}
        {error && <div style={{ color: '#b91c1c', background: '#fee2e2', padding: '10px', borderRadius: '8px', fontSize: '0.88rem' }}>{error}</div>}
        {!loading && !error && filtered.length === 0 && (
          <div style={{ textAlign: 'center', padding: '24px', color: '#64748b', background: '#f8fafc', borderRadius: '10px' }}>لا توجد محاولات مسجلة بعد.</div>
        )}

        {!loading && filtered.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {filtered.map((a) => (
              <div key={a.id} style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px', background: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, color: '#0f172a' }}>{a.studentName}</div>
                  <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                    {a.studentEmail || a.studentId} • {a.examTitle} {a.videoFolderKey ? `• مجلد: ${a.videoFolderKey}` : ''}
                  </div>
                  <div style={{ fontSize: '0.76rem', color: '#94a3b8' }}>
                    محاولة #{a.attemptNumber} • {new Date(a.submittedAt).toLocaleString('ar-EG')} • إجابات: {Object.keys(a.answers || {}).length}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontWeight: 700, fontSize: '0.95rem', color: '#0f172a' }}>{a.score}/{a.totalQuestions}</span>
                  <span style={{ padding: '4px 10px', borderRadius: '999px', fontSize: '0.8rem', fontWeight: 700, background: a.percentage >= 50 ? '#d1fae5' : '#fee2e2', color: a.percentage >= 50 ? '#047857' : '#b91c1c' }}>
                    {a.percentage}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
