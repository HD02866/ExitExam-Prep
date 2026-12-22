export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type UserRole = 'admin' | 'instructor' | 'student';
export type AccountStatus = 'active' | 'inactive' | 'suspended';
export type ExamType = 'exit_exam' | 'course_exam';
export type ExamStatus = 'draft' | 'published' | 'archived';
export type ResultReviewMode =
  | 'no_review'
  | 'review_without_answers'
  | 'review_with_answers';
export type OptionKey = 'A' | 'B' | 'C' | 'D';
export type AttemptStatus = 'in_progress' | 'submitted' | 'expired' | 'terminated';
export type IntegrityStatus = 'clean' | 'warned' | 'flagged_review' | 'auto_submitted' | 'terminated';
export type ViolationEventType =
  | 'fullscreen_exit'
  | 'tab_hidden'
  | 'window_blur'
  | 'navigation_attempt'
  | 'fullscreen_denied';

export interface Database {
  public: {
    Tables: {
      departments: {
        Row: {
          id: string;
          name: string;
          code: string;
          description: string | null;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          code: string;
          description?: string | null;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          code?: string;
          description?: string | null;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: {
          foreignKeyName: string;
          columns: string[];
          isOneToOne?: boolean;
          referencedRelation: string;
          referencedColumns: string[];
        }[];
      };
      profiles: {
        Row: {
          id: string;
          full_name: string;
          email: string;
          role: UserRole;
          department_id: string | null;
          account_status: AccountStatus;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          full_name: string;
          email: string;
          role?: UserRole;
          department_id?: string | null;
          account_status?: AccountStatus;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          full_name?: string;
          email?: string;
          role?: UserRole;
          department_id?: string | null;
          account_status?: AccountStatus;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: {
          foreignKeyName: string;
          columns: string[];
          isOneToOne?: boolean;
          referencedRelation: string;
          referencedColumns: string[];
        }[];
      };
      courses: {
        Row: {
          id: string;
          code: string;
          title: string;
          description: string | null;
          department_id: string;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          code: string;
          title: string;
          description?: string | null;
          department_id: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          code?: string;
          title?: string;
          description?: string | null;
          department_id?: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: {
          foreignKeyName: string;
          columns: string[];
          isOneToOne?: boolean;
          referencedRelation: string;
          referencedColumns: string[];
        }[];
      };
      instructor_departments: {
        Row: {
          id: string;
          instructor_id: string;
          department_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          instructor_id: string;
          department_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          instructor_id?: string;
          department_id?: string;
          created_at?: string;
        };
        Relationships: {
          foreignKeyName: string;
          columns: string[];
          isOneToOne?: boolean;
          referencedRelation: string;
          referencedColumns: string[];
        }[];
      };
      admin_activity_logs: {
        Row: {
          id: string;
          admin_id: string | null;
          admin_email: string;
          admin_name: string;
          action_type: string;
          entity_type: string;
          entity_id: string | null;
          details: Json;
          created_at: string;
        };
        Insert: {
          id?: string;
          admin_id?: string | null;
          admin_email: string;
          admin_name: string;
          action_type: string;
          entity_type: string;
          entity_id?: string | null;
          details?: Json;
          created_at?: string;
        };
        Update: {
          id?: string;
          admin_id?: string | null;
          admin_email?: string;
          admin_name?: string;
          action_type?: string;
          entity_type?: string;
          entity_id?: string | null;
          details?: Json;
          created_at?: string;
        };
        Relationships: {
          foreignKeyName: string;
          columns: string[];
          isOneToOne?: boolean;
          referencedRelation: string;
          referencedColumns: string[];
        }[];
      };
      exams: {
        Row: {
          id: string;
          title: string;
          description: string | null;
          department_id: string;
          exam_type: ExamType;
          course_id: string | null;
          exam_year: number;
          duration_minutes: number;
          total_questions: number;
          max_attempts: number;
          allow_unlimited_attempts: boolean;
          result_review_mode: ResultReviewMode;
          passing_score: number;
          status: ExamStatus;
          created_by: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          title: string;
          description?: string | null;
          department_id: string;
          exam_type: ExamType;
          course_id?: string | null;
          exam_year: number;
          duration_minutes: number;
          total_questions?: number;
          max_attempts?: number;
          allow_unlimited_attempts?: boolean;
          result_review_mode?: ResultReviewMode;
          passing_score?: number;
          status?: ExamStatus;
          created_by: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          title?: string;
          description?: string | null;
          department_id?: string;
          exam_type?: ExamType;
          course_id?: string | null;
          exam_year?: number;
          duration_minutes?: number;
          total_questions?: number;
          max_attempts?: number;
          allow_unlimited_attempts?: boolean;
          result_review_mode?: ResultReviewMode;
          passing_score?: number;
          status?: ExamStatus;
          created_by?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "exams_department_id_fkey";
            columns: ["department_id"];
            isOneToOne: false;
            referencedRelation: "departments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "exams_course_id_fkey";
            columns: ["course_id"];
            isOneToOne: false;
            referencedRelation: "courses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "exams_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
      questions: {
        Row: {
          id: string;
          exam_id: string;
          question_text: string;
          question_order: number;
          explanation: string | null;
          points: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          exam_id: string;
          question_text: string;
          question_order?: number;
          explanation?: string | null;
          points?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          exam_id?: string;
          question_text?: string;
          question_order?: number;
          explanation?: string | null;
          points?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "questions_exam_id_fkey";
            columns: ["exam_id"];
            isOneToOne: false;
            referencedRelation: "exams";
            referencedColumns: ["id"];
          }
        ];
      };
      question_options: {
        Row: {
          id: string;
          question_id: string;
          option_key: OptionKey;
          option_text: string;
          is_correct: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          question_id: string;
          option_key: OptionKey;
          option_text: string;
          is_correct?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          question_id?: string;
          option_key?: OptionKey;
          option_text?: string;
          is_correct?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "question_options_question_id_fkey";
            columns: ["question_id"];
            isOneToOne: false;
            referencedRelation: "questions";
            referencedColumns: ["id"];
          }
        ];
      };
      exam_attempts: {
        Row: {
          id: string;
          exam_id: string;
          student_id: string;
          attempt_number: number;
          status: AttemptStatus;
          started_at: string;
          deadline_at: string;
          submitted_at: string | null;
          earned_marks: number | null;
          max_marks: number | null;
          percentage: number | null;
          passed: boolean | null;
          violation_count: number;
          integrity_status: IntegrityStatus;
          termination_reason: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          exam_id: string;
          student_id: string;
          attempt_number: number;
          status?: AttemptStatus;
          started_at?: string;
          deadline_at: string;
          submitted_at?: string | null;
          earned_marks?: number | null;
          max_marks?: number | null;
          percentage?: number | null;
          passed?: boolean | null;
          violation_count?: number;
          integrity_status?: IntegrityStatus;
          termination_reason?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          exam_id?: string;
          student_id?: string;
          attempt_number?: number;
          status?: AttemptStatus;
          started_at?: string;
          deadline_at?: string;
          submitted_at?: string | null;
          earned_marks?: number | null;
          max_marks?: number | null;
          percentage?: number | null;
          passed?: boolean | null;
          violation_count?: number;
          integrity_status?: IntegrityStatus;
          termination_reason?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "exam_attempts_exam_id_exams_id_fk";
            columns: ["exam_id"];
            isOneToOne: false;
            referencedRelation: "exams";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "exam_attempts_student_id_profiles_id_fk";
            columns: ["student_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
      student_answers: {
        Row: {
          id: string;
          attempt_id: string;
          question_id: string;
          selected_option_id: string | null;
          selected_option_key: OptionKey | null;
          saved_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          attempt_id: string;
          question_id: string;
          selected_option_id?: string | null;
          selected_option_key?: OptionKey | null;
          saved_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          attempt_id?: string;
          question_id?: string;
          selected_option_id?: string | null;
          selected_option_key?: OptionKey | null;
          saved_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "student_answers_attempt_id_exam_attempts_id_fk";
            columns: ["attempt_id"];
            isOneToOne: false;
            referencedRelation: "exam_attempts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "student_answers_question_id_questions_id_fk";
            columns: ["question_id"];
            isOneToOne: false;
            referencedRelation: "questions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "student_answers_selected_option_id_question_options_id_fk";
            columns: ["selected_option_id"];
            isOneToOne: false;
            referencedRelation: "question_options";
            referencedColumns: ["id"];
          }
        ];
      };
    };
    Views: Record<string, never>;
    Functions: {
      get_user_role: {
        Args: { user_id: string };
        Returns: string;
      };
      is_admin: {
        Args: Record<string, unknown>;
        Returns: boolean;
      };
      is_active_user: {
        Args: Record<string, unknown>;
        Returns: boolean;
      };
      validate_exam_for_publication: {
        Args: { p_exam_id: string };
        Returns: {
          is_valid: boolean;
          errors: string[];
          question_count: number;
          total_points: number;
        }[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

export type Profile = Database['public']['Tables']['profiles']['Row'];
export type Department = Database['public']['Tables']['departments']['Row'];
export type Course = Database['public']['Tables']['courses']['Row'];
export type InstructorDepartment = Database['public']['Tables']['instructor_departments']['Row'];
export type AdminActivityLog = Database['public']['Tables']['admin_activity_logs']['Row'];
export type Exam = Database['public']['Tables']['exams']['Row'];
export type Question = Database['public']['Tables']['questions']['Row'];
export type QuestionOption = Database['public']['Tables']['question_options']['Row'];
export type ExamAttempt = Database['public']['Tables']['exam_attempts']['Row'];
export type StudentAnswer = Database['public']['Tables']['student_answers']['Row'];

export interface StudentQuestionFlag {
  id: string;
  attempt_id: string;
  question_id: string;
  created_at: string;
}

export interface ExamViolationEvent {
  id: string;
  attempt_id: string;
  student_id: string;
  event_type: ViolationEventType;
  client_event_id: string;
  details: string | null;
  occurred_at: string;
}

export interface IntegrityPolicySummary {
  warnThreshold: number;
  reviewThreshold: number;
  autoSubmitThreshold: number;
}

export interface QuestionWithOptions extends Question {
  options: QuestionOption[];
}

export interface StudentSafeOption {
  id: string;
  option_key: OptionKey;
  option_text: string;
}

export interface StudentSafeQuestion {
  id: string;
  exam_id: string;
  question_text: string;
  question_order: number;
  points: number;
  options: StudentSafeOption[];
}

export interface StudentAvailableExam {
  id: string;
  title: string;
  description: string | null;
  department_id: string;
  department_code: string;
  department_name: string;
  exam_type: ExamType;
  course_id: string | null;
  course_code: string | null;
  course_title: string | null;
  exam_year: number;
  duration_minutes: number;
  total_questions: number;
  max_attempts: number;
  allow_unlimited_attempts: boolean;
  result_review_mode: ResultReviewMode;
  authorized_extra_attempts: number;
  effective_max_attempts: number;
  passing_score: number;
  attempts_used: number;
  in_progress_attempt_id: string | null;
  latest_attempt_id: string | null;
  latest_attempt_status: AttemptStatus | null;
  latest_attempt_date?: string | null;
  latest_percentage: number | null;
  latest_passed: boolean | null;
  can_start: boolean;
  availability_status:
    | 'available'
    | 'in_progress'
    | 'completed'
    | 'attempts_exhausted'
    | 'awaiting_retake_authorization';
  termination_hold_active?: boolean;
  termination_retake_authorized?: boolean;
}

export interface StudentReviewOptionBase {
  id: string;
  option_key: OptionKey;
  option_text: string;
}

export interface StudentReviewOptionWithAnswer extends StudentReviewOptionBase {
  is_correct: boolean;
}

export interface StudentReviewQuestionWithoutAnswers {
  id: string;
  question_order: number;
  question_text: string;
  points: number;
  options: StudentReviewOptionBase[];
  submitted_option_id: string | null;
  submitted_option_key: OptionKey | null;
  answered: boolean;
}

export interface StudentReviewQuestionWithAnswers
  extends Omit<StudentReviewQuestionWithoutAnswers, 'options'> {
  options: StudentReviewOptionWithAnswer[];
  is_submitted_correct: boolean;
  earned_points: number;
  correct_option_id: string | null;
  correct_option_key: OptionKey | null;
  explanation: string | null;
}

export type StudentAttemptReviewResult =
  | {
      mode: 'no_review';
      allowed: false;
      questions: [];
      message: string;
    }
  | {
      mode: 'review_without_answers';
      allowed: true;
      questions: StudentReviewQuestionWithoutAnswers[];
    }
  | {
      mode: 'review_with_answers';
      allowed: true;
      questions: StudentReviewQuestionWithAnswers[];
    };

export interface ExamAttemptWithExam extends ExamAttempt {
  exam_title: string;
  exam_type: ExamType;
  exam_year: number;
  duration_minutes: number;
  total_questions: number;
  passing_score: number;
  max_attempts: number;
  allow_unlimited_attempts: boolean;
  result_review_mode: ResultReviewMode;
  department_code: string | null;
  department_name: string | null;
  course_code: string | null;
  course_title: string | null;
  answered_count: number;
}

export interface ExamRetakeAuthorization {
  id: string;
  exam_id: string;
  student_id: string;
  source_attempt_id: string | null;
  authorized_by: string | null;
  authorized_by_name: string;
  authorized_by_email: string;
  authorized_by_role: 'admin' | 'instructor';
  additional_attempts: number;
  reason: string;
  revoked_at: string | null;
  revoked_by: string | null;
  revoked_by_name: string | null;
  revoked_by_email: string | null;
  revocation_reason: string | null;
  created_at: string;
}

export type ConversationCategory = 'examination' | 'technical_support' | 'account' | 'general';
export type ConversationStatus = 'open' | 'closed';
export type ConversationRecipientType = 'instructor' | 'admin';

export interface SafeExamRoomOption {
  key: OptionKey;
  text: string;
}

export interface SafeExamRoomQuestion {
  order: number;
  points: number;
  text: string;
  options: SafeExamRoomOption[];
}

export interface SafeExamRoomSession {
  examTitle: string;
  examTypeLabel: string;
  departmentLabel: string;
  courseLabel: string | null;
  attemptNumber: number;
  studentName: string;
  remainingMs: number;
  warningLevel: 'none' | 'warning_1' | 'final_warning_2';
  questions: SafeExamRoomQuestion[];
  initialAnswers: Record<number, OptionKey>;
  initialFlaggedOrders: number[];
}

export interface AdminManagedUser extends Profile {
  username: string | null;
  email_verified: boolean;
  must_change_password: boolean;
  department?: { name: string; code: string } | null;
  assigned_departments?: Array<{ id: string; name: string; code: string }>;
}

export interface ExamWithDetails extends Exam {
  department?: Department | null;
  course?: Course | null;
  creator?: Profile | null;
  question_count?: number;
}
