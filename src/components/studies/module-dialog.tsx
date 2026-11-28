"use client"

import * as React from "react"
import { Pencil, Plus } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useRouter } from "@/i18n/navigation"
import { FormDialog } from "@/components/form-dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { createModule, updateModule } from "@/app/[locale]/(app)/studies/actions"
import type { GoalType, ModuleStatus } from "@/db/schema/studies"
import { getModuleIcon, MODULE_ICON_KEYS } from "@/lib/module-visuals"
import { ModuleDisc } from "@/components/studies/module-disc"
import { cn } from "@/lib/utils"

/** Quick-setup goal types offered as chips when creating a module. */
const GOAL_CHIP_TYPES: GoalType[] = [
  "exam",
  "assignments",
  "term_paper",
  "presentation",
  "oral_exam",
  "project",
  "thesis",
]

/** Renders a module icon from its stored key (stable, module-scope). */
function IconGlyph({ iconKey, className }: { iconKey?: string | null; className?: string }) {
  return React.createElement(getModuleIcon(iconKey), { className })
}

type ModuleData = {
  id?: string
  name: string
  code: string | null
  ects: number | null
  instructor: string | null
  status: ModuleStatus
  icon?: string | null
  color?: string | null
}

export function ModuleDialog({
  semesterId,
  module,
  open: controlledOpen,
  onOpenChange,
}: {
  semesterId: string
  module?: ModuleData
  /** Controlled mode (no trigger rendered) — used by the sidebar menus. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const t = useTranslations("studies")
  const tDialog = useTranslations("studies.moduleDialog")
  const tGoals = useTranslations("goals")
  const router = useRouter()
  const controlled = controlledOpen !== undefined
  const [status, setStatus] = React.useState<ModuleStatus>(module?.status ?? "planned")
  const [icon, setIcon] = React.useState<string | null>(module?.icon ?? null)
  // Colour is no longer pickable (modules have a neutral identity); the stored value is
  // passed through untouched so nothing is lost on edit.
  const color = module?.color ?? null
  const [goalTypes, setGoalTypes] = React.useState<GoalType[]>([])
  const isEdit = Boolean(module?.id)

  const statusLabels: Record<ModuleStatus, string> = {
    planned: t("module.statusPlanned"),
    active: t("module.statusActive"),
    passed: t("module.statusPassed"),
    failed: t("module.statusFailed"),
  }

  async function onSubmit(form: FormData) {
    const numOrNull = (key: string) =>
      form.get(key) !== null && String(form.get(key)).trim() !== "" ? Number(form.get(key)) : null
    const payload = {
      name: String(form.get("name")),
      code: String(form.get("code") || "") || null,
      ects: numOrNull("ects"),
      instructor: String(form.get("instructor") || "") || null,
      status,
      icon,
      color,
    }
    if (isEdit) await updateModule(module!.id!, payload)
    else await createModule(semesterId, { ...payload, goalTypes })
    toast.success(isEdit ? t("updated") : t("created"))
    router.refresh()
  }

  return (
    <FormDialog
      title={isEdit ? t("editModule") : t("newModule")}
      onSubmit={onSubmit}
      scrollable
      contentClassName="sm:max-w-lg"
      {...(controlled
        ? { open: controlledOpen, onOpenChange }
        : {
            trigger: isEdit ? (
              <Pencil className="size-3.5" />
            ) : (
              <>
                <Plus className="size-4" />
                {t("newModule")}
              </>
            ),
            triggerVariant: isEdit ? ("ghost" as const) : ("outline" as const),
            triggerSize: isEdit ? ("icon-sm" as const) : ("sm" as const),
          })}
    >
      <div className="flex items-center gap-3">
        <ModuleDisc icon={icon} name={module?.name} />
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="m-name">{t("module.name")}</Label>
          <Input id="m-name" name="name" defaultValue={module?.name} required />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="m-code">{t("module.code")}</Label>
          <Input id="m-code" name="code" defaultValue={module?.code ?? ""} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="m-ects">{t("module.ects")}</Label>
          <Input
            id="m-ects"
            name="ects"
            type="number"
            min={0}
            max={60}
            defaultValue={module?.ects ?? ""}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="m-instructor">{t("module.instructor")}</Label>
          <Input id="m-instructor" name="instructor" defaultValue={module?.instructor ?? ""} />
        </div>
        <div className="space-y-1.5">
          <Label>{t("module.status")}</Label>
          <Select value={status} onValueChange={(v) => setStatus(v as ModuleStatus)}>
            <SelectTrigger className="w-full">
              <SelectValue>{statusLabels[status]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(statusLabels) as ModuleStatus[]).map((key) => (
                <SelectItem key={key} value={key}>
                  {statusLabels[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Appearance: icon */}
      <div className="space-y-2">
        <Label>{tDialog("appearance")}</Label>
        <div className="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto">
          {MODULE_ICON_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setIcon(key === icon ? null : key)}
              className={cn(
                "flex size-11 items-center justify-center rounded-full border-2 transition-colors",
                icon === key
                  ? "border-accent-brand bg-secondary text-ink"
                  : "text-muted-foreground hover:bg-accent border-transparent"
              )}
              aria-label={tDialog("chooseIcon", { name: key })}
              aria-pressed={icon === key}
            >
              <IconGlyph iconKey={key} className="size-4" />
            </button>
          ))}
        </div>
      </div>

      {!isEdit && (
        <div className="space-y-2">
          <Label>{tGoals("setupPrompt")}</Label>
          <div className="flex flex-wrap gap-1.5">
            {GOAL_CHIP_TYPES.map((gt) => {
              const active = goalTypes.includes(gt)
              return (
                <button
                  key={gt}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    setGoalTypes((prev) => (active ? prev.filter((x) => x !== gt) : [...prev, gt]))
                  }
                  className="bp-chip"
                >
                  {tGoals(`types.${gt}`)}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </FormDialog>
  )
}
