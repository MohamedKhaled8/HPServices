// Module retakes for the digital transformation service (service 7). Pure rules: no Firebase, no React.

/** The training choice a student picks to retake only the modules they failed. */
export const RETAKE_CHOICE = 'إعادة موديول';
export const DEFAULT_RETAKE_MODULE_PRICE = 100;
export const MALAZEM_PRICE = 200;

export type RetakeLanguage = 'العربية' | 'الإنجليزية';
export const RETAKE_LANGUAGES: readonly RetakeLanguage[] = ['العربية', 'الإنجليزية'];

export interface CuitModule {
  id: string;
  /** What the student and the admin read. */
  nameAr: string;
  /** The English part of the module's label on cuit.scu.eg, which the automation ticks. */
  siteLabel: string;
}

/** The seven modules we apply for. A retake picks some of them. */
export const CUIT_MODULES: readonly CuitModule[] = [
  { id: 'it', nameAr: 'أساسيات تكنولوجيا المعلومات ونظم التشغيل', siteLabel: 'Fundamentals of IT' },
  { id: 'word', nameAr: 'معالج النصوص (وورد)', siteLabel: 'Word Processing' },
  { id: 'presentations', nameAr: 'العروض التقديمية (باوربوينت)', siteLabel: 'Presentations' },
  { id: 'excel', nameAr: 'جداول البيانات (إكسل)', siteLabel: 'Excel' },
  { id: 'cyber', nameAr: 'الأمن السيبراني', siteLabel: 'Cyber Security' },
  { id: 'web', nameAr: 'البحث على الإنترنت', siteLabel: 'Web Search' },
  { id: 'mobile', nameAr: 'تطبيقات الموبايل', siteLabel: 'Mobile Applications' }
];

export const MAX_RETAKE_MODULES = CUIT_MODULES.length;

const byId = new Map(CUIT_MODULES.map((m) => [m.id, m]));

export const isRetakeChoice = (trainingChoice: unknown): boolean =>
  String(trainingChoice || '').trim() === RETAKE_CHOICE;

/** Known module ids, without duplicates, in the fixed module order. Anything else is dropped. */
export function normalizeRetakeModules(ids: unknown): string[] {
  const wanted = new Set(Array.isArray(ids) ? ids.map((id) => String(id)) : []);
  return CUIT_MODULES.filter((m) => wanted.has(m.id)).map((m) => m.id);
}

/** The price per module from the service settings; the default while it was never set. */
export function retakeModulePrice(config: { retakeModulePrice?: unknown } | null | undefined): number {
  const price = Number(config?.retakeModulePrice);
  return Number.isFinite(price) && price > 0 ? price : DEFAULT_RETAKE_MODULE_PRICE;
}

export const retakeModuleNames = (ids: unknown): string[] =>
  normalizeRetakeModules(ids).map((id) => byId.get(id)!.nameAr);

export const retakeSiteLabels = (ids: unknown): string[] =>
  normalizeRetakeModules(ids).map((id) => byId.get(id)!.siteLabel);

export interface RetakeSelection {
  modules: string[];
  language: string;
}

/** What the student still has to fix, in Arabic; empty when the retake can be submitted. */
export function retakeProblems({ modules, language }: RetakeSelection): string[] {
  const problems: string[] = [];
  const count = normalizeRetakeModules(modules).length;
  if (count === 0) problems.push('اختار المواد اللي هتعيدها');
  if (count > MAX_RETAKE_MODULES) problems.push(`أقصى عدد ${MAX_RETAKE_MODULES} مواد`);
  if (!RETAKE_LANGUAGES.includes(language as RetakeLanguage)) problems.push('اختار لغة الامتحان');
  return problems;
}

export interface ServiceTotalInput {
  trainingChoice: unknown;
  /** The price of the chosen digital transformation type; not used by a retake. */
  typePrice: number;
  retakeModules: unknown;
  modulePrice: number;
  wantsMalazem: boolean;
}

/** What the student pays: a retake pays per module, any other choice pays the type's price. */
export function digitalTransformationTotal(input: ServiceTotalInput): number {
  const base = isRetakeChoice(input.trainingChoice)
    ? normalizeRetakeModules(input.retakeModules).length * input.modulePrice
    : input.typePrice;
  return base + (input.wantsMalazem ? MALAZEM_PRICE : 0);
}

/** One line for the admin's table: "2 مواد (العربية): ..."; '' when the request is not a retake. */
/** The retake as the admin requests table shows it, one value per column; null when the request is not a retake. */
export interface RetakeColumns {
  modules: string;
  count: number;
  language: string;
}

/** Request fields that only a retake has; the table shows them through {@link retakeColumns}. */
export const RETAKE_REQUEST_KEYS = ['retake_modules', 'retake_language', 'retake_module_price'] as const;

export function retakeColumns(data: Record<string, unknown> | null | undefined): RetakeColumns | null {
  if (!data || !isRetakeChoice(data.exam_language ?? data.selectedExamLanguage)) return null;
  const names = retakeModuleNames(data.retake_modules);
  return { modules: names.join('، '), count: names.length, language: String(data.retake_language || '').trim() };
}

export function retakeSummary(data: Record<string, unknown> | null | undefined): string {
  if (!data || !isRetakeChoice(data.exam_language ?? data.selectedExamLanguage)) return '';
  const names = retakeModuleNames(data.retake_modules);
  const language = String(data.retake_language || '').trim();
  return `${names.length} ${names.length === 1 ? 'مادة' : 'مواد'}${language ? ` (${language})` : ''}: ${names.join('، ')}`;
}
