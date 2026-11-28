"use client"

import { Plus } from "lucide-react"
import { useTranslations } from "next-intl"
import { Link, usePathname, useRouter } from "@/i18n/navigation"
import { optionalToolKeys, visibleModuleTabs } from "@/config/module-tabs"
import type { ModuleToolKey } from "@/db/schema/studies"
import { updateModuleTools } from "@/app/[locale]/(app)/studies/actions"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Switch } from "@/components/ui/switch"

/**
 * A course's sub-navigation as Bento content tabs. The tabs scroll sideways on
 * phones (every target is 44px tall); the "more tools" button stays pinned so it
 * never scrolls out of reach.
 */
export function ModuleTabs({
  basePath,
  aiAvailable,
  enabledTools,
  hasThesisGoal,
  moduleId,
}: {
  basePath: string
  aiAvailable: boolean
  /** The optional tools currently enabled (matrix ⊕ overrides). */
  enabledTools: ModuleToolKey[]
  /** Thesis modules keep an extra tab linking to the thesis planner. */
  hasThesisGoal?: boolean
  moduleId: string
}) {
  const t = useTranslations("moduleTabs")
  const pathname = usePathname()
  const router = useRouter()

  const visible = visibleModuleTabs({ aiAvailable, enabledTools })
  const enabledSet = new Set(enabledTools)

  async function toggleTool(key: ModuleToolKey, next: boolean) {
    await updateModuleTools(moduleId, { [key]: next })
    router.refresh()
  }

  return (
    <div className="bp-coursetabs">
      <nav aria-label={t("label")} className="bp-coursetabs__list">
        {visible.map((tab) => {
          const href = `${basePath}${tab.segment}`
          const active = tab.segment === "" ? pathname === basePath : pathname.startsWith(href)
          return (
            <Link
              key={tab.key}
              href={href}
              aria-current={active ? "page" : undefined}
              className="bp-coursetabs__item"
            >
              {t(tab.key)}
            </Link>
          )
        })}
        {hasThesisGoal && (
          <Link
            href="/thesis"
            aria-current={pathname.startsWith("/thesis") ? "page" : undefined}
            className="bp-coursetabs__item"
          >
            {t("thesisPlanner")}
          </Link>
        )}
      </nav>
      {optionalToolKeys.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button type="button" aria-label={t("moreTools")} className="bp-iconbtn shrink-0" />
            }
          >
            <Plus className="size-5" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel>{t("moreTools")}</DropdownMenuLabel>
            {optionalToolKeys.map((key) => (
              <label
                key={key}
                className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg px-2 text-sm"
              >
                {t(key)}
                <Switch
                  checked={enabledSet.has(key)}
                  onCheckedChange={(next) => toggleTool(key, next)}
                />
              </label>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
