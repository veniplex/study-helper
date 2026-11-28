import { useTranslations } from "next-intl"
import type { ModuleStatus } from "@/db/schema/studies"
import { Badge } from "@/components/ui/badge"

const LABEL_KEY: Record<ModuleStatus, string> = {
  planned: "statusPlanned",
  active: "statusActive",
  passed: "statusPassed",
  failed: "statusFailed",
}

const VARIANT = {
  planned: "outline",
  active: "soft",
  passed: "mint",
  failed: "rose",
} as const

/** Status badge for a module. The word always carries the state; mint and rose only add to it. */
export function ModuleStatusBadge({
  status,
  className,
}: {
  status: ModuleStatus
  className?: string
}) {
  const t = useTranslations("studies.module")
  return (
    <Badge variant={VARIANT[status]} className={className}>
      {t(LABEL_KEY[status])}
    </Badge>
  )
}
