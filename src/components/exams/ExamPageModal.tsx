import React, { useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { buildExamPage } from '../../modules/exams/domain/examPage.ts';
import type { ExamQuestion } from '../../modules/exams/domain/types.ts';
import '../../styles/ExamsSystem.css';

interface ExamPageModalProps {
  title: string;
  page: string;
  questions: ExamQuestion[];
  onClose: () => void;
}

/** An uploaded HTML exam as it was made. The frame cannot reach the site or start downloads. */
export const ExamPageModal: React.FC<ExamPageModalProps> = ({ title, page, questions, onClose }) => {
  const html = useMemo(() => buildExamPage(page, questions), [page, questions]);

  useEffect(() => {
    const blockSaving = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && /^Key[SPU]$/.test(e.code)) e.preventDefault();
    };
    document.addEventListener('keydown', blockSaving, true);
    return () => document.removeEventListener('keydown', blockSaving, true);
  }, []);

  return createPortal(
    <div className="exams-modal-backdrop" role="dialog" aria-modal="true" aria-label={title} onContextMenu={(e) => e.preventDefault()}>
      <div className="exams-page-panel">
        <div className="exams-page-bar">
          <strong>{title}</strong>
          <button type="button" onClick={onClose} aria-label="إغلاق"><X size={20} /></button>
        </div>
        <iframe className="exams-page-frame" title={title} sandbox="allow-scripts allow-modals" srcDoc={html ?? ''} />
      </div>
    </div>,
    document.body
  );
};
