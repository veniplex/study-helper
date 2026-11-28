"use client"

import { useTranslations } from "next-intl"
import { Chip, ChipRow, SegmentedControl } from "@/components/bento"
import { useRouter } from "@/i18n/navigation"

export type PlanView = "plan" | "calendar"

/**
 * Switches the Plan screen between the study plan of a semester and the calendar.
 * The state lives in the URL (?view=, ?semester=) so views can be linked and survive reloads.
 */
export function PlanSwitch({
  view,
  semesters,
  semesterId,
}: {
  view: PlanView
  semesters: { id: string; name: string }[]
  semesterId: string | null
}) {
  const t = useTranslations("planHub")
  const router = useRouter()

  function go(nextView: PlanView, nextSemester: string | null) {
    const params = new URLSearchParams({ view: nextView })
    if (nextView === "plan" && nextSemester) params.set("semester", nextSemester)
    router.replace(`/plan?${params.toString()}`)
  }

  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl<PlanView>
        label={t("viewLabel")}
        value={view}
        onValueChange={(v) => go(v, semesterId)}
        items={[
          { value: "plan", label: t("studyPlan") },
          { value: "calendar", label: t("calendar") },
        ]}
        className="md:max-w-sm"
      />
      {view === "plan" && semesters.length > 1 && (
        <ChipRow aria-label={t("semesterLabel")} className="overflow-x-auto" role="group">
          {semesters.map((s) => (
            <Chip key={s.id} pressed={s.id === semesterId} onClick={() => go("plan", s.id)}>
              {s.name}
            </Chip>
          ))}
        </ChipRow>
      )}
    </div>
  )
}
