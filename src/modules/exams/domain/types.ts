export type ExamQuestionType = 'true_false' | 'single_choice' | 'multiple_choice';

export interface ExamChoice {
  id: string;
  text: string;
}

export interface ExamQuestion {
  id: string;
  type: ExamQuestionType;
  text: string;
  choices: ExamChoice[];
  correctChoiceIds: string[];
  needsReview?: boolean;
  reviewReason?: string;
}

export interface ExamSettings {
  randomizeOrder?: boolean;
  /** The uploaded HTML page, shown to students as it is. Such an exam records no attempts. */
  page?: string;
  [key: string]: unknown;
}

export interface ExamDocument {
  id: string;
  folderCode?: string;
  examFolderId?: string;
  title: string;
  sourceFileName: string;
  sourceFileType: string;
  originalFileId: string;
  dataFileId?: string;
  isPublished: boolean;
  linkedFolderId: string | null;
  linkedFolderName: string | null;
  questions: ExamQuestion[];
  parseWarnings: string[];
  settings?: ExamSettings;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface ExamIndexEntry {
  id: string;
  folderCode?: string;
  examFolderId?: string;
  title: string;
  sourceFileName: string;
  sourceFileType?: string;
  originalFileId: string;
  dataFileId?: string;
  isPublished: boolean;
  linkedFolderId: string | null;
  linkedFolderName: string | null;
  questionCount: number;
  needsReviewCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExamParseResult {
  questions: ExamQuestion[];
  warnings: string[];
  ambiguousPreviewRows?: string[][];
  limitationError?: string;
  page?: string;
}

export interface PublicExamSummary {
  id: string;
  title: string;
  questionCount: number;
  linkedFolderId: string;
  updatedAt: string;
}

export interface StudentExamQuestion {
  id: string;
  type: ExamQuestionType;
  text: string;
  choices: ExamChoice[];
}

export interface StudentExamPayload {
  id: string;
  title: string;
  linkedFolderId?: string | null;
  linkedFolderName?: string | null;
  questions: StudentExamQuestion[];
  /** Exams shown as their original page correct themselves there, so they come with the answers. */
  page?: string;
  pageQuestions?: ExamQuestion[];
}

export interface ExamQuestionGrade {
  questionId: string;
  questionText: string;
  type: ExamQuestionType;
  choices: ExamChoice[];
  selectedChoiceIds: string[];
  correctChoiceIds: string[];
  isCorrect: boolean;
  answered: boolean;
}

export interface ExamSubmissionResult {
  examId: string;
  title: string;
  score: number;
  total: number;
  correctCount: number;
  incorrectCount: number;
  percentage: number;
  attemptId?: string;
  attemptNumber?: number;
  submittedAt?: string;
  results: ExamQuestionGrade[];
}

export interface StudentAttemptSummary {
  id: string;
  examId: string;
  examTitle: string;
  videoFolderKey: string | null;
  attemptNumber: number;
  answers: Record<string, string[]>;
  score: number;
  totalQuestions: number;
  percentage: number;
  submittedAt: string;
}

export interface AdminAttemptRecord extends StudentAttemptSummary {
  studentId: string;
  studentName: string;
  studentEmail: string;
}
