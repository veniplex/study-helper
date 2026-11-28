"use client"

import { useTheme } from "next-themes"
import { useTranslations } from "next-intl"
import { SegmentedControl } from "@/components/bento"

type ThemeChoice = "light" | "dark" | "system"

/** Theme switch for the More menu. */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme()
  const t = useTranslations("theme")

  return (
    <SegmentedControl<ThemeChoice>
      label={t("toggle")}
      value={(theme as ThemeChoice | undefined) ?? "system"}
      onValueChange={setTheme}
      items={[
        { value: "light", label: t("light") },
        { value: "dark", label: t("dark") },
        { value: "system", label: t("system") },
      ]}
    />
  )
}
