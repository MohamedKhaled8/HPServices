import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ClipboardCheck, FileText, History, Loader2 } from 'lucide-react';
import type { PublicExamSummary } from '../../modules/exams/domain/types.ts';
import '../../styles/ExamsSystem.css';

interface FolderExamsDropdownProps {
  exams: PublicExamSummary[];
  loading?: boolean;
  onSelectExam: (examId: string) => void;
  onOpenHistory: () => void;
}

export const FolderExamsDropdown: React.FC<FolderExamsDropdownProps> = ({
  exams,
  loading = false,
  onSelectExam,
  onOpenHistory,
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (exams.length === 0) {
    if (!loading) return null;
    // Stable placeholder with the exact footprint of the real trigger so the header
    // never jumps: the button used to pop in only after the network reply.
    return (
      <div className="exams-dropdown-wrap" aria-busy="true">
        <span className="exams-trigger-btn exams-trigger-btn--loading" role="status" aria-live="polite">
          <span className="exams-trigger-icon" aria-hidden="true">
            <Loader2 size={16} className="animate-spin" />
          </span>
          <span className="exams-trigger-label">جارٍ تحميل الاختبار...</span>
        </span>
      </div>
    );
  }

  return (
    <div className="exams-dropdown-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`exams-trigger-btn ${open ? 'exams-trigger-btn--open' : ''}`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="exams-trigger-icon" aria-hidden="true">
          {loading ? <Loader2 size={16} className="animate-spin" /> : <ClipboardCheck size={16} />}
        </span>
        <span className="exams-trigger-label">ابدأ الاختبار</span>
        <span className="exams-trigger-badge">{exams.length}</span>
        <ChevronDown size={15} className={`exams-trigger-chevron ${open ? 'is-open' : ''}`} />
      </button>

      <div
        className={`exams-dropdown-menu ${open ? 'is-open' : 'is-closed'}`}
        role="menu"
        aria-hidden={!open}
      >
        <div className="exams-dropdown-header">
          <span>الاختبارات المتاحة</span>
          <span className="exams-dropdown-count">{exams.length}</span>
        </div>

        <div className="exams-dropdown-list">
          {exams.map((exam) => (
            <button
              key={exam.id}
              type="button"
              role="menuitem"
              tabIndex={open ? 0 : -1}
              className="exams-dropdown-item"
              onClick={() => {
                setOpen(false);
                onSelectExam(exam.id);
              }}
            >
              <span className="exams-dropdown-item-main">
                <span className="exams-dropdown-item-icon" aria-hidden="true">
                  <FileText size={15} />
                </span>
                <span className="exams-dropdown-item-title">{exam.title}</span>
              </span>
              {exam.questionCount > 0 && <span className="exams-dropdown-item-meta">{exam.questionCount} سؤال</span>}
            </button>
          ))}
        </div>

        <div className="exams-dropdown-divider" />

        <button
          type="button"
          role="menuitem"
          tabIndex={open ? 0 : -1}
          className="exams-dropdown-item exams-dropdown-item--history"
          onClick={() => {
            setOpen(false);
            onOpenHistory();
          }}
        >
          <span className="exams-dropdown-item-main">
            <History size={15} />
            <span>نتائجي السابقة</span>
          </span>
        </button>
      </div>
    </div>
  );
};
