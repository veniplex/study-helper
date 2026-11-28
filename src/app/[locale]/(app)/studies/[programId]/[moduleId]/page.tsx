import { Suspense } from "react"
import { notFound } from "next/navigation"
import { asc, eq } from "drizzle-orm"
import { getTranslations } from "next-intl/server"
import { db } from "@/db"
import { assignment, externalResource, moduleContact, quiz, studyModule } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { isAiAvailable } from "@/lib/ai/registry"
import { decrypt } from "@/lib/crypto"
import { gradeGoalResult } from "@/lib/grades"
import { getModuleFinalGrade } from "@/lib/studies/grades-server"
import { getModuleStats } from "@/lib/learning/stats-server"
import { getTodayQueueSummary } from "@/lib/dashboard/today-plan"
import {
  getCourseAssignments,
  getCourseDecks,
  getDueCardsByCourse,
  getCourseMaterials,
  getCoursePlan,
  getCourseQuizzes,
} from "@/lib/dashboard/course-overview"
import { getUpcomingExams } from "@/lib/dashboard/exams"
import { getCoursePreparedness, getPlanReadiness } from "@/lib/dashboard/readiness"
import { dayKeyInZone } from "@/lib/today"
import { getUserTimeZone } from "@/lib/today-server"
import { BentoGrid, GridItem, Skeleton, Tile, TileEyebrow, TileMeta } from "@/components/bento"
import { AnalyzeButton } from "@/components/learn/analyze-button"
import { CourseExamTile } from "@/components/learn/course-exam-tile"
import type { GoalCardData, GoalReadinessDTO } from "@/components/learn/goal-card"
import { ModuleContactsCard } from "@/components/learn/module-contacts-card"
import { ModuleGradeSummaryCard } from "@/components/learn/module-grade-summary-card"
import { SessionStartDialog } from "@/components/learn/session-start-dialog"
import { TodayHero } from "@/components/learn/today-hero"
import {
  AssignmentsTile,
  CardsTile,
  MaterialsTile,
  PlanTile,
  QuizzesTile,
} from "@/components/studies/course-tiles"
import { ModuleGoalsCard } from "@/components/studies/module-goals-card"
import { ModuleResourcesCard } from "@/components/studies/module-resources-card"
import { cn } from "@/lib/utils"

type Ctx = {
  userId: string
  moduleId: string
  programId: string
  semesterId: string
  basePath: string
  today: string
  timeZone: string | null
}

function TileSkeleton({ span, className }: { span: 2 | 4 | "full"; className?: string }) {
  return <Skeleton variant="tile" className={cn(`bp-col-${span}`, className)} />
}

/** Secondary actions that used to sit at the top: choose what to study, AI analysis. */
async function StudyActions({ userId, moduleId, basePath }: Ctx) {
  const [aiAvailable, decks, quizzes] = await Promise.all([
    isAiAvailable(),
    getCourseDecks(userId, moduleId),
    db.query.quiz.findMany({
      where: eq(quiz.moduleId, moduleId),
      columns: { id: true, title: true },
    }),
  ])
  return (
    <GridItem span="full" className="flex flex-wrap justify-end gap-2">
      {aiAvailable && <AnalyzeButton moduleId={moduleId} basePath={basePath} variant="outline" />}
      <SessionStartDialog
        basePath={basePath}
        moduleId={moduleId}
        decks={decks.map((d) => ({ id: d.id, name: d.name }))}
        quizzes={quizzes}
        variant="outline"
      />
    </GridItem>
  )
}

/** One primary action: continue with due cards, else the next planned session. */
async function HeroSection({ userId, moduleId, semesterId, basePath, today }: Ctx) {
  const [decks, plan, queue, dueByCourse] = await Promise.all([
    getCourseDecks(userId, moduleId),
    getCoursePlan(moduleId, semesterId, today),
    getTodayQueueSummary(userId),
    getDueCardsByCourse(userId, [moduleId]),
  ])
  // Due items of the course: memory states plus 1.x cards not migrated yet.
  const due = dueByCourse.get(moduleId) ?? decks.reduce((sum, d) => sum + d.due, 0)
  const fullest = [...decks].sort((a, b) => b.due - a.due)[0]
  const startHref =
    due > 0 && fullest
      ? `${basePath}/decks/${fullest.id}/study?mode=due&count=100`
      : plan.nextSession
        ? `/plan/${plan.nextSession.semesterId}`
        : null
  return (
    <TodayHero
      namespace="studies.overview.hero"
      minutes={
        (queue.courses.find((c) => c.moduleId === moduleId)?.minutes ?? 0) + (plan.concept ? 0 : plan.todayMinutes)
      }
      dueCards={due}
      openSessions={plan.todayMinutes > 0 ? 1 : 0}
      startHref={startHref}
      nextStepHref={`${basePath}/decks`}
    />
  )
}

/** This course's next exam, with attempts and bonus where the goal has them. */
async function ExamSection({ userId, moduleId, semesterId, basePath, today, timeZone }: Ctx) {
  const t = await getTranslations("studies.overview.exam")
  const tAssess = await getTranslations("studies.assessment")
  const tBonus = await getTranslations("studies.bonus")
  const [exams, mod, finalGrade] = await Promise.all([
    getUpcomingExams(userId, today, timeZone),
    db.query.studyModule.findFirst({
      where: eq(studyModule.id, moduleId),
      columns: { name: true },
      with: { goals: { with: { attempts: { columns: { id: true } } } } },
    }),
    getModuleFinalGrade(moduleId),
  ])
  const next = exams.find((e) => e.courseId === moduleId)
  if (!next || !mod) {
    return (
      <Tile span={2} className="gap-2">
        <TileEyebrow>{t("eyebrow")}</TileEyebrow>
        <TileMeta>{t("none")}</TileMeta>
      </Tile>
    )
  }
  const goal = next.goalId ? mod.goals.find((g) => g.id === next.goalId) : null
  const [preparedness, plan] = await Promise.all([
    getCoursePreparedness(userId, moduleId),
    getPlanReadiness(moduleId, semesterId, next.date, today),
  ])
  const extra = [
    goal && goal.gradingRole === "grade"
      ? tAssess("attemptOf", { n: goal.attempts.length + 1, max: goal.maxAttempts })
      : null,
    mod.goals.some((g) => g.gradingRole === "bonus") && finalGrade?.bonus
      ? finalGrade.bonus.conditionMet
        ? tBonus("met")
        : tBonus("notMet")
      : null,
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <CourseExamTile
      span={2}
      eyebrow={t("eyebrow")}
      exam={{
        courseName: mod.name,
        date: next.date,
        daysLeft: next.daysLeft,
        title: next.title,
        oral: next.oral,
        preparedness,
        planStatus: plan?.status ?? null,
        href: `${basePath}/plan`,
        extra: extra || null,
      }}
    />
  )
}

async function PlanSection({ moduleId, semesterId, basePath, today }: Ctx) {
  return (
    <PlanTile plan={await getCoursePlan(moduleId, semesterId, today)} href={`${basePath}/plan`} />
  )
}

async function MaterialsSection({ userId, moduleId, basePath }: Ctx) {
  return (
    <MaterialsTile
      info={await getCourseMaterials(userId, moduleId)}
      href={`${basePath}/materials`}
    />
  )
}

async function CardsSection({ userId, moduleId, basePath }: Ctx) {
  const decks = await getCourseDecks(userId, moduleId)
  return (
    <CardsTile
      due={decks.reduce((sum, d) => sum + d.due, 0)}
      total={decks.reduce((sum, d) => sum + d.total, 0)}
      href={`${basePath}/decks`}
    />
  )
}

async function QuizzesSection({ userId, moduleId, basePath }: Ctx) {
  return (
    <QuizzesTile info={await getCourseQuizzes(userId, moduleId)} href={`${basePath}/quizzes`} />
  )
}

async function AssignmentsSection({ userId, moduleId, basePath }: Ctx) {
  return (
    <AssignmentsTile
      info={await getCourseAssignments(userId, moduleId)}
      href={`${basePath}/assignments`}
    />
  )
}

/** Goals and grades: the 1.x goal cards as rows, plus the final grade. */
async function GoalsSection({ userId, moduleId, semesterId, basePath, today }: Ctx) {
  const mod = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    with: {
      semester: { with: { program: true } },
      grades: { orderBy: (g) => [asc(g.attempt), asc(g.createdAt)] },
      goals: {
        orderBy: (g) => [asc(g.sortOrder), asc(g.createdAt)],
        with: { attempts: { orderBy: (a) => [asc(a.attempt)] } },
      },
    },
  })
  if (!mod) return null
  const gradingSystem = mod.semester.program.gradingSystem
  const gradeScale = mod.semester.program.gradeScale
  const [stats, finalGrade, assignments] = await Promise.all([
    getModuleStats(userId, moduleId),
    getModuleFinalGrade(moduleId),
    db.query.assignment.findMany({
      where: eq(assignment.moduleId, moduleId),
      columns: { id: true, goalId: true, title: true, status: true, dueDate: true },
    }),
  ])

  // Assignments without a goal belong to the module's first assignments goal.
  const firstAssignmentGoalId = mod.goals.find((g) => g.type === "assignments")?.id ?? null
  const assignmentStatsFor = (goalId: string) => {
    const own = assignments.filter(
      (a) => a.goalId === goalId || (a.goalId == null && goalId === firstAssignmentGoalId)
    )
    const nextDue = own
      .filter((a) => a.status === "open" && a.dueDate != null)
      .sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1))[0]
    return {
      open: own.filter((a) => a.status === "open").length,
      submitted: own.filter((a) => a.status === "submitted").length,
      graded: own.filter((a) => a.status === "graded").length,
      nextDue: nextDue ? { title: nextDue.title, dueDate: nextDue.dueDate! } : null,
    }
  }

  // Traffic-light readiness for the nearest upcoming exam goal; null means no plan yet.
  const examGoal =
    mod.goals
      .filter((g) => (g.type === "exam" || g.type === "oral_exam") && g.dueDate)
      .sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1))[0] ?? null
  const readiness: GoalReadinessDTO =
    examGoal?.dueDate && examGoal.dueDate > today
      ? await getPlanReadiness(moduleId, semesterId, examGoal.dueDate, today)
      : null

  const hasBonusGoal = mod.goals.some((g) => g.gradingRole === "bonus")
  const goalCards: GoalCardData[] = mod.goals.map((g) => {
    const attempts = g.attempts.map((a) => ({
      id: a.id,
      attempt: a.attempt,
      resultPercent: a.resultPercent,
      date: a.date,
      passed: a.passed,
      note: a.note,
    }))
    const goalResult =
      g.gradingRole === "grade"
        ? gradeGoalResult(
            { weight: Number(g.weight), passFail: g.passFail, attempts: g.attempts },
            gradeScale
          )
        : null
    return {
      goal: {
        id: g.id,
        type: g.type,
        title: g.title,
        gradingRole: g.gradingRole,
        weight: g.weight,
        maxAttempts: g.maxAttempts,
        passFail: g.passFail,
        dueDate: g.dueDate,
        config: g.config,
      },
      attempts,
      goalResult: goalResult
        ? {
            grade: goalResult.grade,
            percent: goalResult.percent,
            passed: goalResult.passed,
            attempt: goalResult.attempt,
          }
        : null,
      assignmentStats: g.type === "assignments" ? assignmentStatsFor(g.id) : null,
    }
  })

  return (
    <>
      <GridItem span="full">
        <ModuleGoalsCard
          moduleId={moduleId}
          basePath={basePath}
          cards={goalCards}
          gradingSystem={gradingSystem}
          stats={{ dueCards: stats.dueCards, lastQuizScore: stats.lastQuizScore }}
          bonus={finalGrade?.bonus ?? null}
          readiness={readiness}
        />
      </GridItem>
      {finalGrade && (finalGrade.source != null || mod.grades.length > 0 || hasBonusGoal) && (
        <GridItem span="full">
          <ModuleGradeSummaryCard
            gradingSystem={gradingSystem}
            final={finalGrade}
            legacyGrades={mod.grades.map((g) => ({
              id: g.id,
              value: g.value,
              weight: g.weight,
              attempt: g.attempt,
              gradedAt: g.gradedAt,
              note: g.note,
            }))}
            hasBonusGoal={hasBonusGoal}
          />
        </GridItem>
      )}
    </>
  )
}

/** Instructor, exam type and the free-text notes of the course. */
async function AboutSection({ moduleId }: Ctx) {
  const t = await getTranslations("studies.overview.about")
  const tModule = await getTranslations("studies.module")
  const mod = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    columns: { instructor: true, notes: true },
    with: {
      goals: {
        orderBy: (g) => [asc(g.sortOrder), asc(g.createdAt)],
        columns: { title: true, gradingRole: true },
      },
    },
  })
  if (!mod) return null
  const gradeGoal = mod.goals.find((g) => g.gradingRole === "grade") ?? mod.goals[0] ?? null
  const examType = gradeGoal?.title ?? null
  if (!mod.instructor && !examType && !mod.notes) return null
  return (
    <GridItem span="full">
      <Tile className="gap-2">
        <TileEyebrow>{t("title")}</TileEyebrow>
        <dl className="m-0 flex flex-wrap gap-x-8 gap-y-2 text-sm">
          {mod.instructor && (
            <div>
              <dt className="bp-row__sub">{tModule("instructor")}</dt>
              <dd className="m-0 font-bold">{mod.instructor}</dd>
            </div>
          )}
          {examType && (
            <div>
              <dt className="bp-row__sub">{tModule("examType")}</dt>
              <dd className="m-0 font-bold">{examType}</dd>
            </div>
          )}
        </dl>
        {mod.notes && <p className="m-0 text-sm whitespace-pre-wrap">{mod.notes}</p>}
      </Tile>
    </GridItem>
  )
}

async function ContactsSection({ moduleId }: Ctx) {
  const contacts = await db.query.moduleContact.findMany({
    where: eq(moduleContact.moduleId, moduleId),
    orderBy: (c) => [asc(c.sortOrder), asc(c.createdAt)],
  })
  return (
    <GridItem span="full">
      <ModuleContactsCard moduleId={moduleId} contacts={contacts} />
    </GridItem>
  )
}

async function ResourcesSection({ moduleId }: Ctx) {
  const resources = await db.query.externalResource.findMany({
    where: eq(externalResource.moduleId, moduleId),
    orderBy: (r) => [asc(r.createdAt)],
  })
  return (
    <GridItem span="full">
      <ModuleResourcesCard
        moduleId={moduleId}
        resources={resources.map((r) => ({
          id: r.id,
          type: r.type,
          name: r.name,
          url: r.url,
          username: r.username,
          note: r.encryptedNote ? decrypt(r.encryptedNote) : null,
        }))}
      />
    </GridItem>
  )
}

/**
 * Course overview: one primary action ("Continue studying"), the next exam, plan progress and
 * a tile each for materials, cards, quizzes and assignments; below, the 1.x content (goals and
 * grades, contacts, resources) as lists. The title sits in the shell's TopBar (the layout sets it).
 */
export default async function ModuleOverviewPage({
  params,
}: {
  params: Promise<{ programId: string; moduleId: string }>
}) {
  const { programId, moduleId } = await params
  const session = await requireSession()
  const mod = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    columns: { semesterId: true },
    with: {
      semester: { columns: { programId: true }, with: { program: { columns: { userId: true } } } },
    },
  })
  if (
    !mod ||
    mod.semester.program.userId !== session.user.id ||
    mod.semester.programId !== programId
  ) {
    notFound()
  }
  const timeZone = await getUserTimeZone(session.user.id)
  const ctx: Ctx = {
    userId: session.user.id,
    moduleId,
    programId,
    semesterId: mod.semesterId,
    basePath: `/studies/${programId}/${moduleId}`,
    today: dayKeyInZone(new Date(), timeZone),
    timeZone,
  }

  return (
    <BentoGrid className="bp-grid--dense">
      <Suspense fallback={null}>
        <StudyActions {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span={4} className="h-56!" />}>
        <HeroSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span={2} className="h-56!" />}>
        <ExamSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span={4} />}>
        <PlanSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span={2} />}>
        <MaterialsSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span={2} />}>
        <CardsSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span={2} />}>
        <QuizzesSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span={2} />}>
        <AssignmentsSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span="full" className="h-48!" />}>
        <GoalsSection {...ctx} />
      </Suspense>
      <Suspense fallback={null}>
        <AboutSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span="full" />}>
        <ContactsSection {...ctx} />
      </Suspense>
      <Suspense fallback={<TileSkeleton span="full" />}>
        <ResourcesSection {...ctx} />
      </Suspense>
    </BentoGrid>
  )
}
