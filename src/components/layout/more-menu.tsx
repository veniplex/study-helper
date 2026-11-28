"use client"

import * as React from "react"
import { Popover } from "@base-ui/react/popover"
import { ChevronRight, LogOut } from "lucide-react"
import { useTranslations } from "next-intl"
import { Avatar, List, Row, Sheet } from "@/components/bento"
import { Button } from "@/components/ui/button"
import { moreLinks } from "@/config/nav"
import { Link, usePathname, useRouter } from "@/i18n/navigation"
import { authClient } from "@/lib/auth/client"
import { APP_VERSION, REPO_URL } from "@/lib/version"
import { LocaleSwitcher } from "./locale-switcher"
import { ThemeToggle } from "./theme-toggle"
import { useMediaQuery } from "./use-media-query"

export type ShellUser = { name: string; email: string; image?: string | null; isAdmin: boolean }
export type NewRelease = { version: string; url: string } | null

function initialsOf(name: string): string {
  return (
    name
      .split(" ")
      .map((p) => p[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "?"
  )
}

function MoreContent({
  user,
  newRelease,
  onNavigate,
}: {
  user: ShellUser
  newRelease: NewRelease
  onNavigate: () => void
}) {
  const t = useTranslations("nav")
  const tAuth = useTranslations("auth")
  const tShell = useTranslations("shell")
  const pathname = usePathname()
  const router = useRouter()

  async function logout() {
    await authClient.signOut()
    onNavigate()
    router.push("/login")
    router.refresh()
  }

  return (
    <div className="bp-menu">
      <List>
        {moreLinks
          .filter((link) => !link.adminOnly || user.isAdmin)
          .map((link) => (
            <Row
              key={link.key}
              as={Link}
              href={link.href}
              onClick={onNavigate}
              aria-current={link.match(pathname) ? "page" : undefined}
              title={
                <span className="inline-flex items-center gap-3">
                  <link.icon className="size-5 shrink-0" aria-hidden="true" />
                  {t(link.key)}
                </span>
              }
              trail={<ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />}
            />
          ))}
      </List>
      <div className="bp-menu__group">
        <span className="bp-menu__label">{tShell("appearance")}</span>
        <ThemeToggle />
      </div>
      <div className="bp-menu__group">
        <span className="bp-menu__label">{tShell("language")}</span>
        <LocaleSwitcher />
      </div>
      <Button variant="outline" onClick={logout}>
        <LogOut className="size-5" aria-hidden="true" />
        {tAuth("logout")}
      </Button>
      <p className="m-0 text-center text-xs">
        {newRelease ? (
          <a
            href={newRelease.url}
            target="_blank"
            rel="noreferrer"
            className="text-accent-brand font-bold underline"
          >
            {t("updateAvailable", { version: newRelease.version })} (v{APP_VERSION})
          </a>
        ) : (
          <a href={REPO_URL} target="_blank" rel="noreferrer" className="text-muted underline">
            {tShell("version", { version: APP_VERSION })}
          </a>
        )}
      </p>
    </div>
  )
}

/**
 * The avatar in the TopBar (or the account row in the rail) and everything behind it:
 * a bottom Sheet on phones, a popover from 768px.
 */
export function MoreMenu({
  user,
  newRelease,
  variant = "avatar",
}: {
  user: ShellUser
  newRelease: NewRelease
  variant?: "avatar" | "account"
}) {
  const t = useTranslations("shell")
  const desktop = useMediaQuery("(min-width: 768px)")
  const [open, setOpen] = React.useState(false)
  const close = () => setOpen(false)

  const initials = initialsOf(user.name)
  const triggerContent =
    variant === "account" ? (
      <>
        <Avatar initials={initials} size="sm" />
        <span className="bp-account__text">
          <span>{user.name}</span>
          <span className="bp-account__sub">{user.email}</span>
        </span>
      </>
    ) : (
      <Avatar initials={initials} />
    )
  const triggerClass =
    variant === "account"
      ? "bp-account"
      : "m-0 inline-flex size-11 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0"

  if (!desktop) {
    return (
      <>
        <button
          type="button"
          className={triggerClass}
          aria-label={t("openMore")}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          {triggerContent}
        </button>
        <Sheet open={open} onOpenChange={setOpen} title={user.name} text={user.email}>
          <MoreContent user={user} newRelease={newRelease} onNavigate={close} />
        </Sheet>
      </>
    )
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className={triggerClass}
        aria-label={t("openMore")}
        render={<button type="button" />}
      >
        {triggerContent}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side={variant === "account" ? "top" : "bottom"}
          align={variant === "account" ? "start" : "end"}
          sideOffset={8}
          className="z-60"
        >
          <Popover.Popup className="bp-popover">
            <Popover.Title className="sr-only">{t("more")}</Popover.Title>
            <MoreContent user={user} newRelease={newRelease} onNavigate={close} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
