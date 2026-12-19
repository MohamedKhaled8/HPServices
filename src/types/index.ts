export type TrackKey = 'track1' | 'track2' | 'track3';

export interface AssignmentFileMeta {
  id: string;
  name: string;
  url: string;
  track?: TrackKey;
  storagePath: string;
  folderPath?: string;
  uploadedAt?: any;
}

export interface AssignedFile {
  id: string;
  name: string; // اسم الملف الأصلي
  customName?: string; // الاسم المخصص من الأدمن
  url: string;
  track?: 'track1' | 'track2' | 'track3' | 'unified130' | string;
  assignedAt?: string;
  assignmentId?: string; // معرف التكليف المنطقي
  specialization?: string; // تخصص الطالب الذي أرسل التكليف بناءً عليه
  folderPath?: string; // مسار المجلد الأصلي للملف
  folderName?: string; // اسم المجلد الأصلي للتكليف
}

export interface DistributionReport {
  totalTargeted: number;
  totalSentAssignments: number;
  newStudentsCount: number;
  completedOldStudentsCount: number;
  skippedStudentsCount: number;
  specializationBreakdown: Record<string, { studentCount: number; sentCount: number }>;
  failedCount: number;
  failureReasons?: string[];
}

export interface StudentData {
  id?: string;
  fullNameArabic: string;
  vehicleNameEnglish: string;
  whatsappNumber: string;
  diplomaYear: string;
  diplomaType: string;
  fullNameEnglish?: string;
  address: string | {
    governorate: string;
    city: string;
    street: string;
    building: string;
    siteNumber: string;
    landmark?: string;
  };
  course: string;
  email: string;
  password?: string;
  createdAt?: string;
  college?: string;
  department?: string;
  grade?: string;
  track?: string;
  assignedFile?: AssignedFile; // للتوافق مع الكود القديم
  assignedFiles?: AssignedFile[]; // قائمة الملفات المسندة للطالب
  faculty?: string;
  college_other?: string;
  department_other?: string;
  educational_specialization?: string;
  educational_specialization_other?: string;
  track_category?: string;
  track_name?: string;
  /** أكمل إجبار «سجل بياناتك» (يُضبط تلقائياً بعد طلب الخدمة 1) */
  routeRegistrationCompleted?: boolean;
  nationalID?: string;
  legacyId?: string;
  isMigrated?: boolean;
}

export interface Service {
  id: string;
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  icon: string;
  color: string;
  fields: ServiceField[];
  paymentMethods: string[];
  features?: string[]; // المميزات - اختياري
  requiredDocuments?: string[]; // المستندات المطلوبة - اختياري
}

export interface ServiceField {
  name: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'textarea' | 'readonly' | 'editable' | 'dynamic_list';
  required: boolean;
  options?: string[];
  hasOther?: boolean; // للـ dropdown مع خيار Other
  defaultValue?: string; // القيمة الافتراضية من بيانات المستخدم
}

/** حالة سير الطلب في لوحة الأدمن (تُحفظ في Firestore مع الطلب) */
export type ServiceRequestWorkflowStatus =
  | 'pending'
  | 'submitted'
  | 'receipt_sent'
  | 'completed'
  | 'rejected';

export interface ServiceRequest {
  id?: string;
  studentId: string;
  serviceId: string;
  data: Record<string, any>;
  documents: UploadedFile[];
  paymentMethod?: string;
  status: ServiceRequestWorkflowStatus;
  createdAt?: string;
}

export interface UploadedFile {
  id: string;
  name: string;
  size: number;
  type: string;
  url: string; // base64 for preview, or storage URL after upload
  preview?: string;
  file?: File | Blob; // Actual file object for upload
}

export interface ValidationError {
  field: string;
  message: string;
}

export interface AdminData {
  id?: string;
  email: string;
  isAdmin: boolean;
  createdAt?: string;
}

export interface BookServiceConfig {
  serviceName: string;
  prices: {
    [key: string]: number; // "1": 1750, "2": 3440, etc.
  };
  paymentMethods: {
    instaPay: string;
    cashWallet: string;
  };
}

export interface FeesServiceConfig {
  prices: {
    [year: string]: number; // "2026": 5000, "2027": 5500, etc.
  };
  paymentMethods: {
    instaPay: string;
    cashWallet: string;
  };
}

export type AssignmentDeliveryType = 'personalized' | 'plain' | 'unified';

export interface AssignmentItem {
  id: string;
  name: string;
  price: number;
  deliveryType?: AssignmentDeliveryType;
}

export interface AssignmentsServiceConfig {
  serviceName: string;
  assignments: AssignmentItem[];
  paymentMethods: {
    instaPay: string;
    cashWallet: string;
  };
}

export interface CertificateField {
  name: string;
  label: string;
  type: 'text' | 'date' | 'select';
  required: boolean;
  placeholder?: string;
  options?: string[];
}

export interface CertificateItem {
  id: string;
  name: string;
  price: number;
  imageUrl: string;
  description?: string;
  fields?: CertificateField[];
}

export interface CertificatesServiceConfig {
  certificates: CertificateItem[];
  paymentMethods: {
    instaPay: string;
    cashWallet: string;
  };
}

export interface DigitalTransformationType {
  id: string;
  name: string; // اسم المدينة أو النص المخصص
  price: number;
}

export interface DigitalTransformationConfig {
  transformationTypes: DigitalTransformationType[];
  examLanguage: string[]; // قائمة لغات الامتحان
  paymentMethods: {
    instaPay: string;
    cashWallet: string;
  };
  /** Price of one module in a module retake; see modules/digitalTransformation/domain/retake.ts. */
  retakeModulePrice?: number;
}

export interface FinalReviewConfig {
  serviceName: string; // اسم السيكشن - يمكن تغييره من الأدمن
  paymentAmount: number; // مبلغ الدفع (500 جنيه افتراضياً)
  paymentMethods: {
    instaPay: string;
    cashWallet: string;
  };
}

export interface GraduationProjectPrice {
  id: string;
  price: number; // السعر فقط
}

export interface GraduationProjectConfig {
  serviceName: string;
  features: string[]; // المميزات
  prices: GraduationProjectPrice[]; // الأسعار المتعددة
  paymentMethods: {
    instaPay: string;
    cashWallet: string;
  };
}

export interface StatementEnrollmentConfig {
  serviceName: string;
  paymentAmount: number;
  paymentMethods: {
    instaPay: string;
    cashWallet: string;
  };
}

export interface ServiceSettings {
  [serviceId: string]: boolean | {
    active: boolean;
    disabledFields?: string[];
  };
}

export interface TrainedQA {
  id: string;
  question: string;
  answer: string;
  keywords?: string[];
  category?: string;
  createdAt?: any;
  updatedAt?: any;
  source?: 'manual' | 'trained_from_unanswered';
  usageCount?: number;
  isActive?: boolean;
}

export interface UnansweredQuestion {
  id: string;
  question: string;
  normalizedQuestion: string;
  askCount: number;
  lastAskedAt?: any;
  firstAskedAt?: any;
  status: 'pending' | 'trained' | 'ignored';
  trainedAnswer?: string;
}

