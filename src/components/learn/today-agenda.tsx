"use client"

import * as React from "react"
import { CalendarDays } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useActionErrorToast } from "@/components/action-error-toast"
import { Link, useRouter } from "@/i18n/navigation"
import { toggleSession } from "@/app/[locale]/(app)/plan/schedule-actions"
import { setAssignmentSubmitted } from "@/app/[locale]/(app)/dashboard-actions"
import { List, RowTrail, toast } from "@/components/bento"
import { enqueue, isNetworkError } from "@/lib/offline/outbox"
import { cn } from "@/lib/utils"

export type AgendaSession = {
  kind: "session"
  id: string
  startTime: string
  durationMinutes: number
  done: boolean
  courseName: string
  semesterId: string
  taskTitles: string[]
}

export type AgendaAssignment = {
  kind: "assignment"
  id: string
  title: string
  courseName: string
  /** Negative = overdue. */
  daysLeft: number
  href: string
}

export type AgendaEvent = {
  kind: "event"
  id: string
  title: string
  courseName: string | null
  allDay: boolean
  startsAt: string
  type: "exam" | "deadline" | "lecture" | "other"
}

export type AgendaItem = AgendaSession | AgendaAssignment | AgendaEvent

/**
 * Today's plan as one list: planned sessions and due assignments can be checked off,
 * calendar events are shown for the day. Each row is a 60px Bento row.
 */
export function TodayAgenda({
  items,
  timeZone,
}: {
  items: AgendaItem[]
  /** The user's zone, so event times read the same as the day was computed. */
  timeZone: string | null
}) {
  const t = useTranslations("today.agenda")
  const format = useFormatter()
  const showError = useActionErrorToast()
  const router = useRouter()
  const [pending, startTransition] = React.useTransition()
  const [optimistic, setOptimistic] = React.useState<Record<string, boolean>>({})

  function onToggleSession(id: string, done: boolean) {
    setOptimistic((o) => ({ ...o, [id]: done }))
    startTransition(async () => {
      try {
        await toggleSession(id, done)
        router.refresh()
      } catch (error) {
        // Offline: queue it like card reviews do.
        if (isNetworkError(error)) {
          await enqueue("toggle-session", { sessionId: id, done })
          router.refresh()
          return
        }
        setOptimistic((o) => {
          const next = { ...o }
          delete next[id]
          return next
        })
        showError(error)
      }
    })
  }

  function onSubmitAssignment(id: string, submitted: boolean) {
    setOptimistic((o) => ({ ...o, [id]: submitted }))
    startTransition(async () => {
      try {
        await setAssignmentSubmitted(id, submitted)
        router.refresh()
        // The row leaves the list once submitted, so offer a way back.
        if (submitted) {
          toast(t("submitted"), {
            action: { label: t("undo"), onClick: () => onSubmitAssignment(id, false) },
          })
        }
      } catch (error) {
        setOptimistic((o) => {
          const next = { ...o }
          delete next[id]
          return next
        })
        showError(error)
      }
    })
  }

  if (items.length === 0) {
    return (
      <List>
        <div className="bp-row">
          <span className="bp-row__text">
            <span className="bp-row__title">{t("emptyTitle")}</span>
            <span className="bp-row__sub">{t("emptyText")}</span>
          </span>
        </div>
      </List>
    )
  }

  return (
    <List role="list" aria-label={t("label")}>
      {items.map((item) => {
        if (item.kind === "session") {
          const done = optimistic[item.id] ?? item.done
          const sub = [
            item.startTime,
            item.taskTitles.length > 0
              ? item.taskTitles.length > 1
                ? t("moreTasks", {
                    title: item.taskTitles[0] ?? "",
                    count: item.taskTitles.length - 1,
                  })
                : item.taskTitles[0]
              : null,
          ]
            .filter(Boolean)
            .join(" · ")
          return (
            <div role="listitem" key={`s-${item.id}`} className="bp-row">
              <label className="bp-option min-w-0 flex-1">
                <input
                  type="checkbox"
                  className="bp-check"
                  checked={done}
                  disabled={pending}
                  onChange={(e) => onToggleSession(item.id, e.target.checked)}
                />
                <span className="bp-row__text">
                  <span className={cn("bp-row__title", done && "line-through")}>
                    {t("session", { course: item.courseName })}
                  </span>
                  <span className="bp-row__sub">{sub}</span>
                </span>
              </label>
              <RowTrail>{t("minutes", { count: item.durationMinutes })}</RowTrail>
            </div>
          )
        }
        if (item.kind === "assignment") {
          const submitted = optimistic[item.id] ?? false
          const due =
            item.daysLeft < 0
              ? t("overdue", { count: -item.daysLeft })
              : item.daysLeft === 0
                ? t("dueToday")
                : t("dueIn", { count: item.daysLeft })
          return (
            <div role="listitem" key={`a-${item.id}`} className="bp-row">
              <label className="bp-option min-w-0 flex-1">
                <input
                  type="checkbox"
                  className="bp-check"
                  checked={submitted}
                  disabled={pending}
                  onChange={(e) => onSubmitAssignment(item.id, e.target.checked)}
                />
                <span className="bp-row__text">
                  <span className={cn("bp-row__title", submitted && "line-through")}>
                    {item.title}
                  </span>
                  <span className="bp-row__sub">{`${item.courseName} · ${due}`}</span>
                </span>
              </label>
              <Link
                href={item.href}
                className="bp-row__trail min-h-11 min-w-11 content-center text-center no-underline"
              >
                {t("open")}
              </Link>
            </div>
          )
        }
        const time = item.allDay
          ? t("allDay")
          : format.dateTime(new Date(item.startsAt), {
              hour: "2-digit",
              minute: "2-digit",
              ...(timeZone ? { timeZone } : {}),
            })
        return (
          <div role="listitem" key={`e-${item.id}`} className="bp-row">
            <span className="bp-option min-w-0 flex-1">
              <span className="flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
                <CalendarDays className="size-5" />
              </span>
              <span className="bp-row__text">
                <span className="bp-row__title">{item.title}</span>
                <span className="bp-row__sub">
                  {[time, item.courseName].filter(Boolean).join(" · ")}
                </span>
              </span>
            </span>
            <RowTrail className="text-muted-foreground">{t(`eventType.${item.type}`)}</RowTrail>
          </div>
        )
      })}
    </List>
  )
}
