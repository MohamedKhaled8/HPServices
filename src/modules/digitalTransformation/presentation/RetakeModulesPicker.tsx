import React from 'react';
import { CUIT_MODULES, MAX_RETAKE_MODULES, RETAKE_LANGUAGES, normalizeRetakeModules } from '../domain/retake';

interface RetakeModulesPickerProps {
  modules: string[];
  language: string;
  modulePrice: number;
  showErrors: boolean;
  onModulesChange: (modules: string[]) => void;
  onLanguageChange: (language: string) => void;
}

/** The student's part of a module retake: which modules, which exam language, and what it costs. */
const RetakeModulesPicker: React.FC<RetakeModulesPickerProps> = ({
  modules,
  language,
  modulePrice,
  showErrors,
  onModulesChange,
  onLanguageChange
}) => {
  const chosen = normalizeRetakeModules(modules);
  const toggle = (id: string, checked: boolean) =>
    onModulesChange(normalizeRetakeModules(checked ? [...chosen, id] : chosen.filter((m) => m !== id)));
  const missingModules = showErrors && chosen.length === 0;
  const missingLanguage = showErrors && !language;

  return (
    <div className="retake-modules-picker" style={{ marginTop: '16px' }}>
      <div className={`field-wrapper ${missingLanguage ? 'error-group' : ''}`}>
        <label htmlFor="retake_language" className="field-label-clean">
          لغة الامتحان <span className="field-required">*</span>
        </label>
        <select
          id="retake_language"
          value={language}
          onChange={(e) => onLanguageChange(e.target.value)}
          required
          className={`field-select-clean ${missingLanguage ? 'error-border' : ''}`}
        >
          <option value="">اختر لغة الامتحان...</option>
          {RETAKE_LANGUAGES.map((l) => (
            <option key={l} value={l}>{l}</option>
          ))}
        </select>
      </div>

      <fieldset
        style={{
          marginTop: '16px',
          padding: '14px',
          borderRadius: '12px',
          border: `1px solid ${missingModules ? '#ef4444' : '#cbd5e1'}`,
          background: missingModules ? '#fef2f2' : '#f8fafc'
        }}
      >
        <legend className="field-label-clean" style={{ padding: '0 6px' }}>
          المواد اللي هتعيدها (من 1 لـ {MAX_RETAKE_MODULES}) <span className="field-required">*</span>
        </legend>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
          {CUIT_MODULES.map((m) => (
            <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={chosen.includes(m.id)}
                onChange={(e) => toggle(m.id, e.target.checked)}
                style={{ width: '20px', height: '20px', accentColor: '#2563eb' }}
              />
              <span>{m.nameAr}</span>
            </label>
          ))}
        </div>
        <div style={{ marginTop: '12px', fontWeight: 700, color: chosen.length ? '#1e3a8a' : '#b45309' }}>
          {chosen.length
            ? `عدد المواد: ${chosen.length} × ${modulePrice} جنيه = ${chosen.length * modulePrice} جنيه`
            : 'علّم على المواد اللي محتاج تعيد امتحانها.'}
        </div>
      </fieldset>
    </div>
  );
};

export default RetakeModulesPicker;
