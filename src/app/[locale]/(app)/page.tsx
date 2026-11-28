import type { Metadata } from "next"
import { Suspense } from "react"
import { getFormatter, getTranslations } from "next-intl/server"
import { requireSession } from "@/lib/auth/session"
import { isAiAvailable } from "@/lib/ai/registry"
import { getStudyContext } from "@/lib/studies/context"
import { getDashboardStats } from "@/lib/learning/stats-server"
import { getUserCourses } from "@/lib/dashboard/courses"
import { getUpcomingExams } from "@/lib/dashboard/exams"
import { getCoursePreparedness, getPlanReadiness } from "@/lib/dashboard/readiness"
import {
  getDueAssignments,
  getDueCardCount,
  getPlanAttention,
  getTodayQueueSummary,
  getTodayEvents,
  getTodaySessions,
} from "@/lib/dashboard/today-plan"
import { dayKeyInZone } from "@/lib/today"
import { getUserTimeZone } from "@/lib/today-server"
import { Link } from "@/i18n/navigation"
import { BentoGrid, GridItem, Skeleton, Tile, TileEyebrow, TileMeta } from "@/components/bento"
import { PageHeader } from "@/components/layout/page-header"
import { CourseExamTile } from "@/components/learn/course-exam-tile"
import { OnboardingWizard } from "@/components/learn/onboarding-wizard"
import { TimeZoneSync } from "@/components/learn/time-zone-sync"
import { TodayAgenda, type AgendaItem } from "@/components/learn/today-agenda"
import { TodayPlanBanner } from "@/components/learn/today-banner"
import { TodayHero } from "@/components/learn/today-hero"
import { DueCardsTile, WeekTile } from "@/components/learn/today-tiles"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("today")
  return { title: t("title") }
}

type Day = { userId: string; today: string; timeZone: string | null }

function TileSkeleton({ span, className }: { span: 2 | 4; className?: string }) {
  return <Skeleton variant="tile" className={cn(`bp-col-${span}`, className)} />
}

/** The hero: minutes in today's queue and the one button that starts it. */
async function HeroSection({ userId, today }: Day) {
  const [dueCards, sessions, queue] = await Promise.all([
    getDueCardCount(userId),
    getTodaySessions(userId, today),
    getTodayQueueSummary(userId),
  ])
  const open = sessions.filter((s) => !s.done)
  // The queue's own estimate (reviews, new material the plan scheduled) plus the open 1.x session blocks.
  const minutes =
    queue.minutes + open.filter((s) => s.origin === "sessions").reduce((sum, s) => sum + s.durationMinutes, 0)
  const first = open[0]
  const startHref = dueCards > 0 ? "/study/due" : first ? `/plan/${first.semesterId}` : null
  return (
    <TodayHero
      minutes={minutes}
      dueCards={dueCards}
      openSessions={open.length}
      startHref={startHref}
      nextStepHref="/plan"
    />
  )
}

/** The nearest exam across all courses. */
async function ExamSection({ userId, today, timeZone }: Day) {
  const t = await getTranslations("today.exam")
  const next = (await getUpcomingExams(userId, today, timeZone))[0]
  const course = next ? (await getUserCourses(userId)).find((c) => c.id === next.courseId) : null
  if (!next || !course) {
    return (
      <Tile span={2} className="gap-2">
        <TileEyebrow>{t("eyebrow")}</TileEyebrow>
        <TileMeta>{t("none")}</TileMeta>
        <div>
          <Link
            href="/courses"
            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "no-underline")}
          >
            {t("addDate")}
          </Link>
        </div>
      </Tile>
    )
  }
  const [preparedness, plan] = await Promise.all([
    getCoursePreparedness(userId, course.id),
    getPlanReadiness(course.id, course.semesterId, next.date, today),
  ])
  return (
    <CourseExamTile
      span={2}
      exam={{
        courseName: course.name,
        date: next.date,
        daysLeft: next.daysLeft,
        title: next.title,
        oral: next.oral,
        preparedness,
        planStatus: plan?.status ?? null,
        href: `/studies/${course.programId}/${course.id}`,
      }}
    />
  )
}

/** A banner when the plan can be rebalanced (out of date or earlier sessions still open). */
async function AttentionSection({ userId, today }: Day) {
  const items = await getPlanAttention(userId, today)
  if (items.length === 0) return null
  return (
    <>
      {items.map((item) => (
        <GridItem key={item.semesterId} span="full">
          <TodayPlanBanner semesterId={item.semesterId} missedCount={item.missedCount} />
        </GridItem>
      ))}
    </>
  )
}

/** Today's plan: sessions, assignments that are due and calendar events. */
async function AgendaSection({ userId, today, timeZone }: Day) {
  const t = await getTranslations("today.agenda")
  const [sessions, assignments, events] = await Promise.all([
    getTodaySessions(userId, today),
    getDueAssignments(userId, today),
    getTodayEvents(userId, today, timeZone),
  ])
  const items: AgendaItem[] = [
    ...sessions.map((s) => ({
      kind: "session" as const,
      id: s.id,
      startTime: s.startTime,
      durationMinutes: s.durationMinutes,
      done: s.done,
      courseName: s.courseName,
      semesterId: s.semesterId,
      taskTitles: s.tasks.map((task) => task.title),
    })),
    ...assignments.map((a) => ({
      kind: "assignment" as const,
      id: a.id,
      title: a.title,
      courseName: a.courseName,
      daysLeft: a.daysLeft,
      href: `/studies/${a.programId}/${a.moduleId}/assignments`,
    })),
    ...events.map((e) => ({
      kind: "event" as const,
      id: e.id,
      title: e.title,
      courseName: e.courseName,
      allDay: e.allDay,
      startsAt: e.startsAt,
      type: e.type,
    })),
  ]
  return (
    <GridItem span={4} className="bp-row-2-wide">
      <div className="mb-2 flex items-center justify-between gap-3 px-1">
        <h2 className="bp-tile__eyebrow m-0">{t("title")}</h2>
        <Link
          href="/plan"
          className="text-accent-brand inline-flex min-h-11 items-center text-sm font-bold no-underline"
        >
          {t("openPlan")}
        </Link>
      </div>
      <TodayAgenda items={items} timeZone={timeZone} />
    </GridItem>
  )
}

async function DueSection({ userId }: Day) {
  return <DueCardsTile count={await getDueCardCount(userId)} />
}

async function WeekSection({ userId }: Day) {
  return <WeekTile stats={await getDashboardStats(userId)} />
}

/**
 * Today: what to do now. The hero answers with minutes and one button, the nearest exam
 * and today's plan sit next to it. Every group streams in on its own, so the hero never
 * waits for the slower widgets.
 */
export default async function TodayPage() {
  const session = await requireSession()
  const userId = session.user.id
  const t = await getTranslations("today")
  const format = await getFormatter()
  const timeZone = await getUserTimeZone(userId)
  const today = dayKeyInZone(new Date(), timeZone)
  const day: Day = { userId, today, timeZone }
  const firstName = session.user.name.split(" ")[0] || session.user.name

  const courses = await getUserCourses(userId)
  const dateLabel = format.dateTime(new Date(`${today}T12:00:00Z`), {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  })

  if (courses.length === 0) {
    const [context, aiConfigured] = await Promise.all([getStudyContext(userId), isAiAvailable()])
    return (
      <>
        <PageHeader title={t("title")} eyebrow={dateLabel} />
        <TimeZoneSync known={timeZone != null} />
        <OnboardingWizard
          name={firstName}
          hasProgram={context.programs.length > 0}
          hasSemester={context.tree.length > 0}
          hasModule={false}
          programId={context.activeProgram?.id ?? null}
          semesterId={context.tree[0]?.id ?? null}
          isAdmin={session.user.role === "admin"}
          aiConfigured={aiConfigured}
        />
      </>
    )
  }

  return (
    <>
      <PageHeader title={t("title")} eyebrow={dateLabel} />
      <TimeZoneSync known={timeZone != null} />
      <BentoGrid className="bp-grid--dense">
        <Suspense fallback={<TileSkeleton span={4} className="h-56!" />}>
          <HeroSection {...day} />
        </Suspense>
        <Suspense fallback={<TileSkeleton span={2} className="h-56!" />}>
          <ExamSection {...day} />
        </Suspense>
        <Suspense fallback={null}>
          <AttentionSection {...day} />
        </Suspense>
        <Suspense fallback={<TileSkeleton span={4} className="h-72! bp-row-2-wide" />}>
          <AgendaSection {...day} />
        </Suspense>
        <Suspense fallback={<TileSkeleton span={2} />}>
          <DueSection {...day} />
        </Suspense>
        <Suspense fallback={<TileSkeleton span={2} className="bp-tablet-full h-44!" />}>
          <WeekSection {...day} />
        </Suspense>
      </BentoGrid>
    </>
  )
}
