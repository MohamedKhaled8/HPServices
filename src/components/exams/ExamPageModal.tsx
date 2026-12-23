import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { buildExamPage, readExamPageAnswers } from '../../modules/exams/domain/examPage.ts';
import type { ExamQuestion } from '../../modules/exams/domain/types.ts';
import '../../styles/ExamsSystem.css';

interface ExamPageModalProps {
  title: string;
  page: string;
  questions: ExamQuestion[];
  onClose: () => void;
  /** Saves the student's result. Left out in the dashboard preview. */
  onSubmit?: (answers: Record<string, string[]>, submissionId: string) => Promise<unknown>;
}

/** An uploaded HTML exam as it was made. The frame cannot reach the site or start downloads. */
export const ExamPageModal: React.FC<ExamPageModalProps> = ({ title, page, questions, onClose, onSubmit }) => {
  const html = useMemo(() => buildExamPage(page, questions), [page, questions]);

  const frameRef = useRef<HTMLIFrameElement>(null);
  const lastRef = useRef<{ answers: Record<string, string[]>; id: string } | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');

  const save = useCallback(async () => {
    const sent = lastRef.current;
    if (!sent || !onSubmit) return;
    setSaveState('saving');
    let next: 'saved' | 'failed' = 'saved';
    try {
      await onSubmit(sent.answers, sent.id);
    } catch {
      next = 'failed';
    }
    if (lastRef.current === sent) setSaveState(next);
  }, [onSubmit]);

  useEffect(() => {
    if (!onSubmit) return;
    const onMessage = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const answers = readExamPageAnswers(e.data, questions);
      if (!answers) return;
      lastRef.current = { answers, id: `sub_${crypto.randomUUID()}` };
      void save();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [questions, onSubmit, save]);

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
          <span className="exams-page-status" role="status">
            {saveState === 'saving' && 'جاري حفظ درجتك...'}
            {saveState === 'saved' && 'درجتك اتحفظت في حسابك'}
            {saveState === 'failed' && (
              <>
                درجتك ما اتحفظتش
                <button type="button" onClick={() => void save()}>حاول تاني</button>
              </>
            )}
          </span>
          <button type="button" className="exams-page-close" onClick={onClose} aria-label="إغلاق"><X size={20} /></button>
        </div>
        <iframe ref={frameRef} className="exams-page-frame" title={title} sandbox="allow-scripts allow-modals" srcDoc={html ?? ''} />
      </div>
    </div>,
    document.body
  );
};
