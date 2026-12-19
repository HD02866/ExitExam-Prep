import { and, asc, eq, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  courses,
  departments,
  instructorDepartments,
} from '@/db/schema/mysql/academic';
import {
  questionOptions,
  questions,
  type MySqlExam,
} from '@/db/schema/mysql/exams';
import {
  mapCourseRow,
  mapDepartmentRow,
  mapExamRow,
  mapQuestionOptionRow,
  mapQuestionRow,
} from '@/lib/db/mappers';
import type {
  Course,
  Department,
  ExamWithDetails,
  OptionKey,
  QuestionWithOptions,
} from '@/types/database.types';

const OPTION_KEY_ORDER: OptionKey[] = ['A', 'B', 'C', 'D'];

export async function verifyDepartmentAuthorization(
  userId: string,
  userRole: string,
  departmentId: string
): Promise<boolean> {
  if (userRole === 'admin') return true;
  if (userRole !== 'instructor') return false;

  const [assignment] = await mysqlDb
    .select({ id: instructorDepartments.id })
    .from(instructorDepartments)
    .where(
      and(
        eq(instructorDepartments.instructorId, userId),
        eq(instructorDepartments.departmentId, departmentId)
      )
    )
    .limit(1);

  return Boolean(assignment);
}

export async function getInstructorAssignedDepartments(
  instructorId: string
): Promise<Department[]> {
  const rows = await mysqlDb
    .select({ department: departments })
    .from(instructorDepartments)
    .innerJoin(departments, eq(instructorDepartments.departmentId, departments.id))
    .where(eq(instructorDepartments.instructorId, instructorId))
    .orderBy(asc(departments.name));

  return rows.map((row) => mapDepartmentRow(row.department));
}

export async function hydrateExamsWithDetails(
  examRows: MySqlExam[]
): Promise<ExamWithDetails[]> {
  if (examRows.length === 0) {
    return [];
  }

  const deptIds = Array.from(new Set(examRows.map((e) => e.departmentId)));
  const courseIds = Array.from(
    new Set(examRows.map((e) => e.courseId).filter((id): id is string => Boolean(id)))
  );

  const [deptRows, courseRows] = await Promise.all([
    deptIds.length > 0
      ? mysqlDb.select().from(departments).where(inArray(departments.id, deptIds))
      : Promise.resolve([]),
    courseIds.length > 0
      ? mysqlDb.select().from(courses).where(inArray(courses.id, courseIds))
      : Promise.resolve([]),
  ]);

  const deptMap = new Map<string, Department>(
    deptRows.map((row) => {
      const mapped = mapDepartmentRow(row);
      return [mapped.id, mapped];
    })
  );

  const courseMap = new Map<string, Course>(
    courseRows.map((row) => {
      const mapped = mapCourseRow(row);
      return [mapped.id, mapped];
    })
  );

  return examRows.map((row) => {
    const mappedExam = mapExamRow(row);
    return {
      ...mappedExam,
      department: deptMap.get(mappedExam.department_id) ?? null,
      course: mappedExam.course_id ? courseMap.get(mappedExam.course_id) ?? null : null,
    };
  });
}

export async function fetchQuestionsWithOptionsForExam(
  examId: string
): Promise<QuestionWithOptions[]> {
  const questionRows = await mysqlDb
    .select()
    .from(questions)
    .where(eq(questions.examId, examId))
    .orderBy(asc(questions.questionOrder));

  if (questionRows.length === 0) {
    return [];
  }

  const questionIds = questionRows.map((q) => q.id);
  const optionRows = await mysqlDb
    .select()
    .from(questionOptions)
    .where(inArray(questionOptions.questionId, questionIds));

  const optionsByQuestionId = new Map<string, ReturnType<typeof mapQuestionOptionRow>[]>();
  for (const optRow of optionRows) {
    const mapped = mapQuestionOptionRow(optRow);
    const list = optionsByQuestionId.get(mapped.question_id) ?? [];
    list.push(mapped);
    optionsByQuestionId.set(mapped.question_id, list);
  }

  return questionRows.map((qRow) => {
    const mappedQ = mapQuestionRow(qRow);
    const qOptions = (optionsByQuestionId.get(mappedQ.id) ?? []).sort(
      (a, b) => OPTION_KEY_ORDER.indexOf(a.option_key) - OPTION_KEY_ORDER.indexOf(b.option_key)
    );
    return {
      ...mappedQ,
      options: qOptions,
    };
  });
}
