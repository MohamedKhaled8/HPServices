import React from 'react';
import { cleanAccountValue, ownAccountProblems } from '../domain/ownAccount';

interface OwnAccountFieldsProps {
  hasAccount: boolean;
  email: string;
  code: string;
  showErrors: boolean;
  onHasAccountChange: (hasAccount: boolean) => void;
  onEmailChange: (email: string) => void;
  onCodeChange: (code: string) => void;
}

/** Asks the student whether they already have an account on the exam site, and for its email and access code. */
const OwnAccountFields: React.FC<OwnAccountFieldsProps> = ({
  hasAccount,
  email,
  code,
  showErrors,
  onHasAccountChange,
  onEmailChange,
  onCodeChange
}) => {
  const problems = showErrors && hasAccount ? ownAccountProblems(email, code) : {};
  const field = (
    id: string,
    label: string,
    value: string,
    problem: string | undefined,
    onChange: (value: string) => void,
    input: React.InputHTMLAttributes<HTMLInputElement>
  ) => (
    <div className={`field-wrapper ${problem ? 'error-group' : ''}`}>
      <label htmlFor={id} className="field-label-clean">
        {label} <span className="field-required">*</span>
      </label>
      <input
        id={id}
        dir="ltr"
        value={value}
        onChange={(e) => onChange(cleanAccountValue(e.target.value))}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={Boolean(problem)}
        aria-describedby={problem ? `${id}_problem` : undefined}
        className={`field-input-clean ${problem ? 'error-border' : ''}`}
        {...input}
      />
      {problem && (
        <p id={`${id}_problem`} style={{ margin: '6px 0 0', fontSize: '13px', fontWeight: 600, color: '#dc2626' }}>
          {problem}
        </p>
      )}
    </div>
  );

  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <label
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: '12px',
          padding: '16px',
          borderRadius: '12px',
          border: `1px solid ${hasAccount ? '#2563eb' : '#cbd5e1'}`,
          background: hasAccount ? '#eff6ff' : '#f8fafc',
          cursor: 'pointer'
        }}
      >
        <input
          type="checkbox"
          checked={hasAccount}
          onChange={(e) => onHasAccountChange(e.target.checked)}
          style={{ flexShrink: 0, width: '22px', height: '22px', marginTop: '2px', accentColor: '#2563eb' }}
        />
        <span>
          <span style={{ display: 'block', fontWeight: 700, color: '#1e3a8a' }}>
            أيوه، عملت حساب على منصة التحول الرقمي قبل كده
          </span>
          <span style={{ display: 'block', marginTop: '4px', fontSize: '14px', lineHeight: 1.7, color: '#475569' }}>
            علّم هنا لو عملت حساب بنفسك ومش عارف تكمّل، وإحنا هنكمّل لك الباقي. لو أول مرة تقدّم، سيبها فاضية.
          </span>
        </span>
      </label>

      {hasAccount && (
        <>
          <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.7, color: '#475569' }}>
            اكتب نفس البيانات اللي بتدخل بيها على المنصة. خد بالك من الحروف الكبيرة والصغيرة، ومن غير مسافات.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))', gap: '16px' }}>
            {field('cuit_account_email', 'الإيميل بتاع المنصة', email, problems.email, onEmailChange, {
              type: 'text',
              inputMode: 'email',
              placeholder: 'name@gmail.com'
            })}
            {field('cuit_account_code', 'الباسورد (كود الدخول)', code, problems.code, onCodeChange, { type: 'text' })}
          </div>
        </>
      )}
    </div>
  );
};

export default OwnAccountFields;
