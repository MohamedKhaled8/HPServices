// Which parts of the digital transformation settings an admin actually edited.
// Saving only those parts means a save can never overwrite the payment numbers by accident.

export interface DigitalTransformationSettings {
  transformationTypes: { id: string; name: string; price: number }[];
  examLanguage: string[];
  paymentMethods: { instaPay: string; cashWallet: string };
  retakeModulePrice?: number;
}

export type DigitalTransformationSettingsPatch = Partial<DigitalTransformationSettings>;

const SECTIONS = ['transformationTypes', 'examLanguage', 'paymentMethods', 'retakeModulePrice'] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The sections of `draft` that differ from `saved`; an empty object when nothing changed. */
export function settingsChanges(
  saved: DigitalTransformationSettings,
  draft: DigitalTransformationSettings
): DigitalTransformationSettingsPatch {
  const patch: Record<string, unknown> = {};
  for (const key of SECTIONS) {
    if (!same(saved[key], draft[key])) patch[key] = draft[key];
  }
  return patch as DigitalTransformationSettingsPatch;
}

/** Arabic reasons the patch must not be saved; empty when it is safe. */
export function settingsPatchProblems(patch: DigitalTransformationSettingsPatch): string[] {
  const problems: string[] = [];
  if (patch.paymentMethods) {
    const { instaPay, cashWallet } = patch.paymentMethods;
    if (!String(instaPay || '').trim() && !String(cashWallet || '').trim()) {
      problems.push('أرقام الدفع فاضية، اكتب رقم واحد على الأقل');
    }
  }
  if ('retakeModulePrice' in patch) {
    const price = Number(patch.retakeModulePrice);
    if (!Number.isFinite(price) || price <= 0) problems.push('سعر مادة الإعادة لازم يكون رقم أكبر من صفر');
  }
  return problems;
}
