import React, { useEffect, useRef, useState } from 'react';
import { cleanAccountValue, ownAccountProblems } from '../domain/ownAccount';
import './NewAccountDialog.css';
import { withoutLimitWords } from '../../../utils/limitWords';

interface NewAccountDialogProps {
  studentName: string;
  onRun: (
    account: { email: string; password: string; code?: string },
    onProgress: (message: string) => void
  ) => Promise<{ result: 'ready' | 'needsCode' | 'resetSent'; appointments: string[] }>;
  onClose: () => void;
}

/** Takes another email for a student, with or without its password, and applies for them on the exam site with it. */
const NewAccountDialog: React.FC<NewAccountDialogProps> = ({ studentName, onRun, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [stage, setStage] = useState<'account' | 'code' | 'resetSent' | 'done'>('account');
  const [progress, setProgress] = useState('');
  const [problem, setProblem] = useState('');
  const [appointments, setAppointments] = useState<string[]>([]);
  const busy = Boolean(progress);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const cleanEmail = cleanAccountValue(email).toLowerCase();
    const emailProblem = ownAccountProblems(cleanEmail, 'x').email;
    if (emailProblem) return setProblem(emailProblem);
    if (stage === 'code' && !/^\d{4,8}$/.test(code)) return setProblem('اكتب الرمز اللي وصل للطالب على الإيميل');
    setProblem('');
    setProgress(stage === 'code' ? 'بنسجّل الطالب على الموقع…' : password ? 'بندخل على الموقع بالإيميل ده…' : 'بنكتب الإيميل على الموقع…');
    try {
      const outcome = await onRun(
        { email: cleanEmail, password: cleanAccountValue(password), code: stage === 'code' ? code : undefined },
        setProgress
      );
      setAppointments(outcome.appointments);
      setStage(outcome.result === 'ready' ? 'done' : outcome.result === 'needsCode' ? 'code' : 'resetSent');
    } catch (error) {
      setProblem(withoutLimitWords(error instanceof Error ? error.message : 'حصل خطأ. جرّب تاني.'));
    } finally {
      setProgress('');
    }
  };

  const restart = () => {
    setStage('account');
    setCode('');
    setProblem('');
  };

  return (
    <dialog
      ref={dialogRef}
      dir="rtl"
      className="new-account"
      aria-labelledby="new_account_title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form onSubmit={run} noValidate>
        <h3 id="new_account_title">التقديم بإيميل جديد</h3>
        {studentName && <p className="new-account-student">{studentName}</p>}

        {stage === 'account' && (
          <div className="new-account-stage">
            <label htmlFor="new_account_email">الإيميل</label>
            <input
              id="new_account_email"
              dir="ltr"
              type="text"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              placeholder="name@gmail.com"
              value={email}
              disabled={busy}
              onChange={(e) => setEmail(e.target.value)}
            />
            <label htmlFor="new_account_password">
              الباسورد (كود الدخول) <span>اختياري</span>
            </label>
            <input
              id="new_account_password"
              dir="ltr"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={password}
              disabled={busy}
              onChange={(e) => setPassword(e.target.value)}
              aria-describedby="new_account_hint"
            />
            <p id="new_account_hint" className="new-account-hint">
              لو الطالب ناسي الباسورد سيبه فاضي. الموقع هيبعت رسالة على الإيميل ده، فلازم الطالب يقدر يفتحه.
            </p>
          </div>
        )}

        {stage === 'code' && (
          <div className="new-account-stage">
            <p>
              الموقع بعت رمز تحقق على <bdi>{email}</bdi>. خده من الطالب واكتبه هنا خلال 10 دقايق.
            </p>
            <label htmlFor="new_account_code">رمز التحقق</label>
            <input
              id="new_account_code"
              className="new-account-code"
              dir="ltr"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              maxLength={8}
              value={code}
              disabled={busy}
              onChange={(e) =>
                setCode(e.target.value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, ''))
              }
            />
          </div>
        )}

        {stage === 'resetSent' && (
          <p className="new-account-stage" role="status">
            الإيميل ده عليه حساب قديم. الموقع بعت للطالب رابط على <bdi>{email}</bdi> عشان يرجّع كود الدخول. خد الكود
            منه، وبعدها اضغط "اكتب الباسورد".
          </p>
        )}

        {stage === 'done' && (
          <p className="new-account-stage new-account-done" role="status">
            تم التقديم{appointments.length > 0 && `. المواعيد: ${appointments.join(' و ')}`}. كود فوري هييجي لما تضغط "مكتمل".
          </p>
        )}

        <p className="new-account-progress" role="status">{progress}</p>
        {problem && <p className="new-account-problem" role="alert">{problem}</p>}

        <div className="new-account-actions">
          {(stage === 'account' || stage === 'code') && (
            <button type="submit" className="new-account-run" disabled={busy}>
              {busy ? 'جاري التنفيذ…' : stage === 'code' ? 'كمّل التقديم' : 'نفّذ'}
            </button>
          )}
          {stage === 'resetSent' && (
            <button type="button" className="new-account-run" onClick={restart}>اكتب الباسورد</button>
          )}
          {stage === 'code' && (
            <button type="button" onClick={restart} disabled={busy}>رجوع</button>
          )}
          <button type="button" onClick={onClose} disabled={busy}>{stage === 'done' ? 'تمام' : 'إلغاء'}</button>
        </div>
      </form>
    </dialog>
  );
};

export default NewAccountDialog;
