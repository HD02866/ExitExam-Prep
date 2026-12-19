import { relations } from 'drizzle-orm';
import { user, session, account, authChallenges, recoveryCodes } from './auth';
import { departments, profiles, courses, instructorDepartments } from './academic';
import { adminActivityLogs } from './audit';
import { exams, questions, questionOptions } from './exams';
import {
  examAttempts,
  studentAnswers,
  studentQuestionFlags,
  examViolationEvents,
  examRetakeAuthorizations,
} from './attempts';
import {
  conversations,
  conversationMessages,
  conversationReads,
} from './messages';

// Better Auth User Relations (MySQL Dialect)
export const userRelations = relations(user, ({ one, many }) => ({
  profile: one(profiles, {
    fields: [user.id],
    references: [profiles.id],
  }),
  sessions: many(session),
  accounts: many(account),
  authChallenges: many(authChallenges),
  recoveryCodes: many(recoveryCodes),
}));

export const recoveryCodesRelations = relations(recoveryCodes, ({ one }) => ({
  user: one(user, {
    fields: [recoveryCodes.userId],
    references: [user.id],
  }),
}));

export const authChallengesRelations = relations(authChallenges, ({ one }) => ({
  user: one(user, {
    fields: [authChallenges.userId],
    references: [user.id],
  }),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

// Departments Relations (MySQL Dialect)
export const departmentsRelations = relations(departments, ({ many }) => ({
  profiles: many(profiles),
  courses: many(courses),
  instructorDepartments: many(instructorDepartments),
  exams: many(exams),
}));

// Profiles Relations (MySQL Dialect)
export const profilesRelations = relations(profiles, ({ one, many }) => ({
  user: one(user, {
    fields: [profiles.id],
    references: [user.id],
  }),
  department: one(departments, {
    fields: [profiles.departmentId],
    references: [departments.id],
  }),
  instructorDepartments: many(instructorDepartments),
  createdExams: many(exams),
  examAttempts: many(examAttempts),
  examViolationEvents: many(examViolationEvents),
  retakeAuthorizationsReceived: many(examRetakeAuthorizations, {
    relationName: 'retakeStudent',
  }),
  retakeAuthorizationsGranted: many(examRetakeAuthorizations, {
    relationName: 'retakeAuthorizer',
  }),
  activityLogs: many(adminActivityLogs),
}));

// Courses Relations (MySQL Dialect)
export const coursesRelations = relations(courses, ({ one, many }) => ({
  department: one(departments, {
    fields: [courses.departmentId],
    references: [departments.id],
  }),
  exams: many(exams),
}));

// Instructor Departments Relations (MySQL Dialect)
export const instructorDepartmentsRelations = relations(
  instructorDepartments,
  ({ one }) => ({
    instructor: one(profiles, {
      fields: [instructorDepartments.instructorId],
      references: [profiles.id],
    }),
    department: one(departments, {
      fields: [instructorDepartments.departmentId],
      references: [departments.id],
    }),
  })
);

// Admin Activity Logs Relations (MySQL Dialect)
export const adminActivityLogsRelations = relations(adminActivityLogs, ({ one }) => ({
  admin: one(profiles, {
    fields: [adminActivityLogs.adminId],
    references: [profiles.id],
  }),
}));

// Exams Relations (MySQL Dialect)
export const examsRelations = relations(exams, ({ one, many }) => ({
  department: one(departments, {
    fields: [exams.departmentId],
    references: [departments.id],
  }),
  course: one(courses, {
    fields: [exams.courseId],
    references: [courses.id],
  }),
  creator: one(profiles, {
    fields: [exams.createdBy],
    references: [profiles.id],
  }),
  questions: many(questions),
  attempts: many(examAttempts),
  retakeAuthorizations: many(examRetakeAuthorizations),
}));

// Questions Relations (MySQL Dialect)
export const questionsRelations = relations(questions, ({ one, many }) => ({
  exam: one(exams, {
    fields: [questions.examId],
    references: [exams.id],
  }),
  options: many(questionOptions),
  answers: many(studentAnswers),
  flags: many(studentQuestionFlags),
}));

// Question Options Relations (MySQL Dialect)
export const questionOptionsRelations = relations(questionOptions, ({ one, many }) => ({
  question: one(questions, {
    fields: [questionOptions.questionId],
    references: [questions.id],
  }),
  studentAnswers: many(studentAnswers),
}));

// Exam Attempts Relations (MySQL Dialect)
export const examAttemptsRelations = relations(examAttempts, ({ one, many }) => ({
  exam: one(exams, {
    fields: [examAttempts.examId],
    references: [exams.id],
  }),
  student: one(profiles, {
    fields: [examAttempts.studentId],
    references: [profiles.id],
  }),
  answers: many(studentAnswers),
  flags: many(studentQuestionFlags),
  violations: many(examViolationEvents),
}));

// Student Answers Relations (MySQL Dialect)
export const studentAnswersRelations = relations(studentAnswers, ({ one }) => ({
  attempt: one(examAttempts, {
    fields: [studentAnswers.attemptId],
    references: [examAttempts.id],
  }),
  question: one(questions, {
    fields: [studentAnswers.questionId],
    references: [questions.id],
  }),
  selectedOption: one(questionOptions, {
    fields: [studentAnswers.selectedOptionId],
    references: [questionOptions.id],
  }),
}));

// Student Question Flags Relations (MySQL Dialect)
export const studentQuestionFlagsRelations = relations(studentQuestionFlags, ({ one }) => ({
  attempt: one(examAttempts, {
    fields: [studentQuestionFlags.attemptId],
    references: [examAttempts.id],
  }),
  question: one(questions, {
    fields: [studentQuestionFlags.questionId],
    references: [questions.id],
  }),
}));

// Exam Violation Events Relations (MySQL Dialect)
export const examViolationEventsRelations = relations(examViolationEvents, ({ one }) => ({
  attempt: one(examAttempts, {
    fields: [examViolationEvents.attemptId],
    references: [examAttempts.id],
  }),
  student: one(profiles, {
    fields: [examViolationEvents.studentId],
    references: [profiles.id],
  }),
}));

// Exam Retake Authorizations Relations (MySQL Dialect)
export const examRetakeAuthorizationsRelations = relations(
  examRetakeAuthorizations,
  ({ one }) => ({
    exam: one(exams, {
      fields: [examRetakeAuthorizations.examId],
      references: [exams.id],
    }),
    student: one(profiles, {
      fields: [examRetakeAuthorizations.studentId],
      references: [profiles.id],
      relationName: 'retakeStudent',
    }),
    authorizer: one(profiles, {
      fields: [examRetakeAuthorizations.authorizedBy],
      references: [profiles.id],
      relationName: 'retakeAuthorizer',
    }),
    sourceAttempt: one(examAttempts, {
      fields: [examRetakeAuthorizations.sourceAttemptId],
      references: [examAttempts.id],
    }),
    revoker: one(profiles, {
      fields: [examRetakeAuthorizations.revokedBy],
      references: [profiles.id],
      relationName: 'retakeRevoker',
    }),
  })
);

// Internal Communication Relations (MySQL Dialect)
export const conversationsRelations = relations(conversations, ({ one, many }) => ({
  creator: one(profiles, {
    fields: [conversations.creatorId],
    references: [profiles.id],
    relationName: 'conversationCreator',
  }),
  student: one(profiles, {
    fields: [conversations.studentId],
    references: [profiles.id],
    relationName: 'conversationStudent',
  }),
  department: one(departments, {
    fields: [conversations.departmentId],
    references: [departments.id],
  }),
  exam: one(exams, {
    fields: [conversations.examId],
    references: [exams.id],
  }),
  assignedInstructor: one(profiles, {
    fields: [conversations.assignedInstructorId],
    references: [profiles.id],
    relationName: 'conversationInstructor',
  }),
  assignedAdmin: one(profiles, {
    fields: [conversations.assignedAdminId],
    references: [profiles.id],
    relationName: 'conversationAdmin',
  }),
  messages: many(conversationMessages),
  reads: many(conversationReads),
}));

export const conversationMessagesRelations = relations(
  conversationMessages,
  ({ one }) => ({
    conversation: one(conversations, {
      fields: [conversationMessages.conversationId],
      references: [conversations.id],
    }),
    sender: one(profiles, {
      fields: [conversationMessages.senderId],
      references: [profiles.id],
    }),
  })
);

export const conversationReadsRelations = relations(
  conversationReads,
  ({ one }) => ({
    conversation: one(conversations, {
      fields: [conversationReads.conversationId],
      references: [conversations.id],
    }),
    user: one(profiles, {
      fields: [conversationReads.userId],
      references: [profiles.id],
    }),
  })
);
