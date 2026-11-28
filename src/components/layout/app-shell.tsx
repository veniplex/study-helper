"use client"

import * as React from "react"
import { ArrowLeft, Search } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  ChatDock,
  ChatDockProvider,
  ChatDockToggle,
  useChatDockOpen,
} from "@/components/ai/chat-dock"
import { IconButton, TabBar, TopBar } from "@/components/bento"
import { Pomodoro } from "@/components/pomodoro"
import { isFocusedRoute } from "@/config/focus-routes"
import { moreLinks, visibleNavItems } from "@/config/nav"
import { Link, usePathname } from "@/i18n/navigation"
import { getModuleIcon } from "@/lib/module-visuals"
import { CommandPalette } from "./command-palette"
import { MoreMenu, type NewRelease, type ShellUser } from "./more-menu"
import { OfflineBanner } from "./offline-banner"
import { PageHeaderProvider, usePageHeaderState } from "./page-header"

/** The active semester's courses, shown in the rail from 1200px. */
export type RailCourses = {
  programId: string
  semesterName: string | null
  modules: { id: string; name: string; icon: string | null }[]
}

type ShellProps = {
  user: ShellUser
  appName: string
  newRelease: NewRelease
  aiAvailable: boolean
  railCourses: RailCourses | null
  models: { ref: string; label: string }[]
  initialModel: string | null
  /** Every module of the active program: the chat and the timer can be assigned to any. */
  modules: { id: string; name: string }[]
  children: React.ReactNode
}

function CourseGlyph({ iconKey }: { iconKey: string | null }) {
  return React.createElement(getModuleIcon(iconKey), {
    className: "size-5 shrink-0",
    "aria-hidden": true,
  })
}

function Rail({
  appName,
  aiAvailable,
  railCourses,
  user,
  newRelease,
}: Pick<ShellProps, "appName" | "aiAvailable" | "railCourses" | "user" | "newRelease">) {
  const t = useTranslations("nav")
  const pathname = usePathname()
  const items = visibleNavItems(aiAvailable)
  return (
    <aside className="bp-rail print:hidden">
      <div className="bp-rail__brand">{appName}</div>
      <nav aria-label={t("mainNav")} className="bp-rail__nav">
        {items.map((item) => (
          <Link
            key={item.key}
            href={item.href}
            className="bp-rail__item"
            aria-current={item.match(pathname) ? "page" : undefined}
          >
            <item.icon className="size-5 shrink-0" aria-hidden="true" />
            <span>{t(item.key)}</span>
          </Link>
        ))}
      </nav>
      {railCourses && railCourses.modules.length > 0 && (
        <nav aria-label={t("courses")} className="bp-rail__courses">
          <div className="bp-rail__heading">{railCourses.semesterName ?? t("courses")}</div>
          {railCourses.modules.map((mod) => {
            const href = `/studies/${railCourses.programId}/${mod.id}`
            return (
              <Link
                key={mod.id}
                href={href}
                className="bp-rail__course"
                aria-current={pathname.startsWith(href) ? "page" : undefined}
              >
                <CourseGlyph iconKey={mod.icon} />
                <span>{mod.name}</span>
              </Link>
            )
          })}
        </nav>
      )}
      <div className="bp-rail__footer">
        <MoreMenu user={user} newRelease={newRelease} variant="account" />
      </div>
    </aside>
  )
}

function useDefaultTitle(aiAvailable: boolean): string | null {
  const t = useTranslations("nav")
  const pathname = usePathname()
  if (pathname.startsWith("/calendar")) return t("calendar")
  const nav = visibleNavItems(aiAvailable).find((i) => i.match(pathname))
  if (nav) return t(nav.key)
  const more = moreLinks.find((l) => l.match(pathname))
  return more ? t(more.key) : null
}

function ShellTopBar({
  user,
  newRelease,
  aiAvailable,
  appName,
  onSearch,
  setTimerSlot,
}: Pick<ShellProps, "user" | "newRelease" | "aiAvailable" | "appName"> & {
  onSearch: () => void
  setTimerSlot: (el: HTMLElement | null) => void
}) {
  const tCommon = useTranslations("common")
  const header = usePageHeaderState()
  const fallback = useDefaultTitle(aiAvailable)
  const title = header?.title ?? fallback ?? appName

  return (
    <div className="bp-shelltop print:hidden">
      <TopBar
        className="bp-shelltop__inner"
        title={title}
        // A page that sets a title owns the h1; for the others the page keeps its own h1.
        titleAs={header?.title ? "h1" : "p"}
        eyebrow={header?.eyebrow}
        back={
          header?.backHref ? (
            <IconButton
              as={Link}
              href={header.backHref}
              label={header.backLabel ?? tCommon("back")}
              tone="surface"
            >
              <ArrowLeft className="size-5" aria-hidden="true" />
            </IconButton>
          ) : undefined
        }
        trailing={
          <div className="bp-shelltop__actions">
            <button
              type="button"
              className="bp-iconbtn bp-shellsearch"
              aria-label={tCommon("search")}
              aria-keyshortcuts="Control+K Meta+K"
              onClick={onSearch}
            >
              <Search className="size-5" aria-hidden="true" />
              <span className="bp-shellsearch__text" aria-hidden="true">
                {tCommon("search")}
              </span>
              <kbd className="bp-shellsearch__kbd" aria-hidden="true">
                ⌘K
              </kbd>
            </button>
            {/* The timer chip is portalled in here by Pomodoro. */}
            <span ref={setTimerSlot} className="contents" />
            {aiAvailable && <ChatDockToggle />}
            <span className="bp-shell__avatar-top">
              <MoreMenu user={user} newRelease={newRelease} />
            </span>
          </div>
        }
      />
    </div>
  )
}

function ShellInner({
  user,
  appName,
  newRelease,
  aiAvailable,
  railCourses,
  models,
  initialModel,
  modules,
  children,
}: ShellProps) {
  const t = useTranslations("nav")
  const pathname = usePathname()
  const focused = isFocusedRoute(pathname)
  const chatOpen = useChatDockOpen()
  const [paletteOpen, setPaletteOpen] = React.useState(false)
  const [timerSlot, setTimerSlot] = React.useState<HTMLElement | null>(null)
  const items = visibleNavItems(aiAvailable)

  return (
    <div
      id="app-shell"
      className="bp-shell"
      data-focused={focused}
      data-chat={chatOpen ? "open" : "closed"}
    >
      <a href="#main" className="bp-skip">
        {t("skipToContent")}
      </a>
      {!focused && (
        <Rail
          appName={appName}
          aiAvailable={aiAvailable}
          railCourses={railCourses}
          user={user}
          newRelease={newRelease}
        />
      )}
      <div className="bp-shell__main">
        {!focused && (
          <ShellTopBar
            user={user}
            newRelease={newRelease}
            aiAvailable={aiAvailable}
            appName={appName}
            onSearch={() => setPaletteOpen(true)}
            setTimerSlot={setTimerSlot}
          />
        )}
        <main id="main" tabIndex={-1} className="bp-shell__content">
          {focused ? (
            <div className="bp-shell__column">
              <OfflineBanner />
              {children}
            </div>
          ) : (
            <div className="bp-page">
              <OfflineBanner />
              {children}
            </div>
          )}
        </main>
      </div>
      {!focused && (
        <TabBar
          className="bp-shell__tabbar print:hidden"
          label={t("mainNav")}
          linkAs={Link}
          items={items.map((item) => ({
            href: item.href,
            current: item.match(pathname),
            icon: <item.icon className="size-5 shrink-0" aria-hidden="true" />,
            label: <span className="bp-tabbar__label">{t(item.key)}</span>,
          }))}
        />
      )}
      {!focused && aiAvailable && (
        <ChatDock models={models} initialModel={initialModel} modules={modules} />
      )}
      <Pomodoro modules={modules} slot={timerSlot} hideTrigger={focused} />
      <CommandPalette
        aiAvailable={aiAvailable}
        isAdmin={user.isAdmin}
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
      />
    </div>
  )
}

/**
 * The signed-in app chrome: skip link, TabBar (phones) or rail (from 768px),
 * TopBar, offline banner, chat panel and the timer. Focused flows (see
 * config/focus-routes) drop everything but a centred column.
 */
export function AppShell(props: ShellProps) {
  return (
    <PageHeaderProvider>
      <ChatDockProvider>
        <ShellInner {...props} />
      </ChatDockProvider>
    </PageHeaderProvider>
  )
}
