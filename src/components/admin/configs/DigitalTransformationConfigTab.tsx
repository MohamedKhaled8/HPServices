import React, { useState, useEffect } from 'react';
import { Save, X, Loader2 } from 'lucide-react';
import { DigitalTransformationConfig, DigitalTransformationType } from '../../../types';
import { subscribeToDigitalTransformationConfig, updateDigitalTransformationConfig } from '../../../services/firebaseService';
import { settingsChanges } from '../../../modules/digitalTransformation/domain/configChanges';
import { RETAKE_CHOICE, retakeModulePrice } from '../../../modules/digitalTransformation/domain/retake';

interface DigitalTransformationConfigTabProps {
  showAlert: (title: string, message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}

/** The settings with every field present, so the page can compare and edit them. */
const withDefaults = (config: DigitalTransformationConfig): DigitalTransformationConfig => ({
  transformationTypes: config.transformationTypes || [],
  examLanguage: config.examLanguage || [],
  paymentMethods: {
    instaPay: config.paymentMethods?.instaPay || '',
    cashWallet: config.paymentMethods?.cashWallet || ''
  },
  retakeModulePrice: retakeModulePrice(config)
});

const DigitalTransformationConfigTab: React.FC<DigitalTransformationConfigTabProps> = ({ showAlert }) => {
  // `saved` is what the database holds; `draft` is what the admin is editing. Only the difference is saved.
  const [saved, setSaved] = useState<DigitalTransformationConfig | null>(null);
  const [draft, setDraft] = useState<DigitalTransformationConfig | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [newTransformationTypeName, setNewTransformationTypeName] = useState<string>('');
  const [newTransformationTypePrice, setNewTransformationTypePrice] = useState<string>('');
  const [newExamLanguage, setNewExamLanguage] = useState<string>('');

  useEffect(() => {
    const unsubscribe = subscribeToDigitalTransformationConfig((config) => {
      // No settings means they did not load: show nothing rather than numbers that could be saved over the real ones.
      const next = config ? withDefaults(config) : null;
      setSaved(next);
      setDraft((current) => (current && next ? current : next));
      setIsLoading(false);
    });
    return () => unsubscribe();
  }, []);

  const changes = saved && draft ? settingsChanges(saved, draft) : {};
  const hasChanges = Object.keys(changes).length > 0;

  const handleSaveDigitalTransformationConfig = async () => {
    if (!saved || !draft || isSaving) return;
    if (!hasChanges) {
      showAlert('تنبيه', 'مفيش تغيير يتحفظ.', 'info');
      return;
    }
    setIsSaving(true);
    try {
      await updateDigitalTransformationConfig(changes);
      showAlert('نجاح', 'تم حفظ الإعدادات بنجاح!', 'success');
    } catch (error: any) {
      showAlert('خطأ', error.message || 'حدث خطأ أثناء حفظ الإعدادات', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddTransformationType = () => {
    if (!newTransformationTypeName || !newTransformationTypePrice || !draft) return;
    const price = parseFloat(newTransformationTypePrice);
    if (isNaN(price) || price <= 0) {
      showAlert('تنبيه', 'يرجى إدخال سعر صحيح', 'warning');
      return;
    }

    const newType: DigitalTransformationType = {
      id: Date.now().toString(),
      name: newTransformationTypeName,
      price: price
    };

    setDraft({ ...draft, transformationTypes: [...draft.transformationTypes, newType] });
    setNewTransformationTypeName('');
    setNewTransformationTypePrice('');
  };

  const handleRemoveTransformationType = (id: string) => {
    if (!draft) return;
    if (confirm('هل أنت متأكد من حذف هذا النوع؟')) {
      setDraft({ ...draft, transformationTypes: draft.transformationTypes.filter(t => t.id !== id) });
    }
  };

  const handleAddExamLanguage = () => {
    const value = newExamLanguage.trim();
    if (!value || !draft) return;
    if (value === RETAKE_CHOICE) {
      showAlert('تنبيه', `"${RETAKE_CHOICE}" بيظهر للطالب لوحده، ومش محتاج يتضاف هنا.`, 'info');
      return;
    }
    setDraft({ ...draft, examLanguage: [...draft.examLanguage, value] });
    setNewExamLanguage('');
  };

  const handleRemoveExamLanguage = (index: number) => {
    if (!draft) return;
    if (confirm('هل أنت متأكد من حذف هذه اللغة؟')) {
      setDraft({ ...draft, examLanguage: draft.examLanguage.filter((_, i) => i !== index) });
    }
  };

  const setPaymentNumber = (key: 'instaPay' | 'cashWallet', value: string) => {
    if (!draft) return;
    setDraft({ ...draft, paymentMethods: { ...draft.paymentMethods, [key]: value } });
  };

  if (isLoading) {
    return (
      <div className="admin-content" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '300px' }}>
        <Loader2 className="animate-spin text-amber-500" size={32} />
      </div>
    );
  }

  if (!draft) {
    return (
      <div className="admin-content digital-transformation-section">
        <div className="no-items-message">
          إعدادات التحول الرقمي لم تتحمّل. حدّث الصفحة وجرّب تاني، ومفيش أي حاجة اتغيّرت.
        </div>
      </div>
    );
  }

  return (
    <div className="admin-content digital-transformation-section">
      <div className="books-section">
        <div className="section-header">
          <h2>إعدادات خدمة التحول الرقمي</h2>
          <button
            type="button"
            onClick={handleSaveDigitalTransformationConfig}
            className="save-button"
            disabled={isSaving || !hasChanges}
          >
            <Save size={18} />
            {isSaving ? 'جاري الحفظ...' : 'حفظ'}
          </button>
        </div>

        <div className="book-config-form">
          <div className="form-group">
            <label>أنواع التحول الرقمي</label>
            <div className="transformation-types-list">
              {draft.transformationTypes.length > 0 ? (
                draft.transformationTypes.map((type) => (
                  <div key={type.id} className="transformation-type-item">
                    <div className="type-info">
                      <div className="type-name">{type.name}</div>
                      <div className="type-price">{type.price} جنيه</div>
                    </div>
                    <button
                      onClick={() => handleRemoveTransformationType(type.id)}
                      className="remove-assignment-button"
                      title="حذف"
                    >
                      <X size={16} />
                    </button>
                  </div>
                ))
              ) : (
                <div className="no-items-message">لا توجد أنواع مضافة</div>
              )}
            </div>

            <div className="add-transformation-type-section">
              <div className="add-transformation-type-form">
                <div className="input-group">
                  <label>اسم المدينة أو النص المخصص</label>
                  <input
                    type="text"
                    placeholder="أدخل اسم المدينة أو النص المخصص"
                    value={newTransformationTypeName}
                    onChange={(e) => setNewTransformationTypeName(e.target.value)}
                    className="config-input-enhanced"
                  />
                </div>
                <div className="input-group">
                  <label>السعر بالجنيه</label>
                  <input
                    type="number"
                    placeholder="أدخل السعر"
                    value={newTransformationTypePrice}
                    onChange={(e) => setNewTransformationTypePrice(e.target.value)}
                    className="config-input-enhanced"
                    min="0"
                    step="0.01"
                  />
                </div>
                <button onClick={handleAddTransformationType} className="add-price-button-enhanced">
                  <span>إضافة نوع</span>
                </button>
              </div>
            </div>
          </div>

          <div className="form-group">
            <label>أنواع التدريب المتاحة (كانت تسمى لغات الامتحان)</label>
            <div className="exam-languages-list">
              {draft.examLanguage.length > 0 ? (
                draft.examLanguage.map((language, index) => (
                  <div key={index} className="exam-language-item">
                    <div className="language-name">{language}</div>
                    <button
                      onClick={() => handleRemoveExamLanguage(index)}
                      className="remove-assignment-button"
                      title="حذف"
                    >
                      <X size={16} />
                    </button>
                  </div>
                ))
              ) : (
                <div className="no-items-message">لا توجد أنواع مضافة</div>
              )}
            </div>

            <div className="add-exam-language-section">
              <div className="add-exam-language-form">
                <div className="input-group">
                  <label>إضافة نوع تدريب جديد</label>
                  <input
                    type="text"
                    placeholder="أدخل نوع التدريب (مثال: اختبار بالعربي)"
                    value={newExamLanguage}
                    onChange={(e) => setNewExamLanguage(e.target.value)}
                    className="config-input-enhanced"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        handleAddExamLanguage();
                      }
                    }}
                  />
                </div>
                <button onClick={handleAddExamLanguage} className="add-price-button-enhanced">
                  <span>إضافة</span>
                </button>
              </div>
            </div>
          </div>

          <div className="form-group">
            <label>سعر المادة في "{RETAKE_CHOICE}"</label>
            <div className="payment-numbers">
              <div className="payment-item">
                <label>جنيه للمادة الواحدة</label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={draft.retakeModulePrice ?? ''}
                  onChange={(e) => setDraft({ ...draft, retakeModulePrice: Number(e.target.value) })}
                  className="config-input"
                />
              </div>
            </div>
            <div className="no-items-message">
              الطالب اللي يختار "{RETAKE_CHOICE}" يدفع السعر ده × عدد المواد اللي هيعيدها.
            </div>
          </div>

          <div className="form-group">
            <label>أرقام الدفع</label>
            <div className="payment-numbers">
              <div className="payment-item">
                <label>instaPay</label>
                <input
                  type="text"
                  value={draft.paymentMethods.instaPay}
                  onChange={(e) => setPaymentNumber('instaPay', e.target.value)}
                  className="config-input"
                />
              </div>
              <div className="payment-item">
                <label>محفظة الكاش</label>
                <input
                  type="text"
                  value={draft.paymentMethods.cashWallet}
                  onChange={(e) => setPaymentNumber('cashWallet', e.target.value)}
                  className="config-input"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default DigitalTransformationConfigTab;
