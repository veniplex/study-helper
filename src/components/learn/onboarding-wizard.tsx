"use client"

import * as React from "react"
import { Check } from "lucide-react"
import { useTranslations } from "next-intl"
import { Link } from "@/i18n/navigation"
import {
  BentoGrid,
  GridItem,
  List,
  Tile,
  TileEyebrow,
  TileMeta,
  TileTitle,
  TileValue,
} from "@/components/bento"
import { ProgramDialog } from "@/components/studies/program-dialog"
import { SemesterDialog } from "@/components/studies/semester-dialog"
import { ModuleDialog } from "@/components/studies/module-dialog"
import { Button, buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * First-run flow shown on Today until the student has a first course: a hero tile with the
 * number of steps left and the one button that starts the next step, and the three steps as a
 * list. Each step opens the matching dialog; finishing one refreshes the page and the flow
 * moves on through fresh server props.
 */
export function OnboardingWizard({
  name,
  hasProgram,
  hasSemester,
  hasModule,
  programId,
  semesterId,
  isAdmin,
  aiConfigured,
}: {
  name: string
  hasProgram: boolean
  hasSemester: boolean
  hasModule: boolean
  programId: string | null
  semesterId: string | null
  isAdmin: boolean
  aiConfigured: boolean
}) {
  const t = useTranslations("onboarding")
  const [openStep, setOpenStep] = React.useState<null | "program" | "semester" | "module">(null)

  const steps = [
    { key: "program" as const, done: hasProgram, enabled: true },
    { key: "semester" as const, done: hasSemester, enabled: hasProgram },
    { key: "module" as const, done: hasModule, enabled: hasSemester },
  ]
  const current = steps.find((s) => !s.done && s.enabled)
  const left = steps.filter((s) => !s.done).length
  const allDone = left === 0

  return (
    <BentoGrid className="bp-grid--dense">
      <Tile tone="inverse" span={4} className="justify-between gap-3">
        <TileEyebrow>{t("eyebrow", { name })}</TileEyebrow>
        <div className="flex items-baseline gap-2">
          <TileValue xl>{left}</TileValue>
          <span className="bp-tile__title">{t("stepsLeft", { count: left })}</span>
        </div>
        <TileMeta>{t("intro")}</TileMeta>
        {current && (
          <div>
            <Button variant="accent" onClick={() => setOpenStep(current.key)}>
              {t(`start_${current.key}`)}
            </Button>
          </div>
        )}
        {allDone && semesterId && (
          <div>
            <Link
              href={`/plan/${semesterId}`}
              className={cn(buttonVariants({ variant: "accent" }), "no-underline")}
            >
              {t("planCta")}
            </Link>
          </div>
        )}
      </Tile>

      <GridItem span={2}>
        <h2 className="bp-tile__eyebrow m-0 mb-2 px-1">{t("title")}</h2>
        <List role="list" aria-label={t("title")}>
          {steps.map((step, i) => {
            const isCurrent = step.key === current?.key
            return (
              <div role="listitem" key={step.key} className="bp-row">
                <span className="bp-option min-w-0 flex-1 gap-3">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-bold",
                      step.done ? "bg-inverse text-on-inverse" : "bg-surface-2 text-ink"
                    )}
                  >
                    {step.done ? <Check className="size-4" /> : i + 1}
                  </span>
                  <span className="bp-row__text">
                    <span className="bp-row__title">{t(`step_${step.key}`)}</span>
                    <span className="bp-row__sub">{t(`step_${step.key}_desc`)}</span>
                  </span>
                </span>
                <span className="bp-row__trail text-muted-foreground">
                  {step.done ? t("done") : isCurrent ? t("next") : t("later")}
                </span>
              </div>
            )
          })}
        </List>
      </GridItem>

      {isAdmin && !aiConfigured && (
        <Tile tone="sky" span={2} className="gap-2">
          <TileTitle as="h2">{t("aiTitle")}</TileTitle>
          <TileMeta>{t("aiDesc")}</TileMeta>
          <div>
            <Link
              href="/admin/ai"
              className={cn(buttonVariants({ variant: "onTile", size: "sm" }), "no-underline")}
            >
              {t("aiCta")}
            </Link>
          </div>
        </Tile>
      )}

      {/* Controlled dialogs driven by the steps */}
      <ProgramDialog
        hideTrigger
        open={openStep === "program"}
        onOpenChange={(o) => setOpenStep(o ? "program" : null)}
      />
      {programId && (
        <SemesterDialog
          programId={programId}
          open={openStep === "semester"}
          onOpenChange={(o) => setOpenStep(o ? "semester" : null)}
        />
      )}
      {semesterId && (
        <ModuleDialog
          semesterId={semesterId}
          open={openStep === "module"}
          onOpenChange={(o) => setOpenStep(o ? "module" : null)}
        />
      )}
    </BentoGrid>
  )
}
