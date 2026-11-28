import {
  BookOpen,
  CalendarDays,
  ChartColumn,
  GraduationCap,
  ScrollText,
  Settings,
  Shield,
  Sparkles,
  Sun,
  type LucideIcon,
} from "lucide-react"

export type NavKey = "today" | "courses" | "plan" | "insights" | "ask"

export type NavItem = {
  /** Translation key under the `nav` namespace */
  key: NavKey
  href: string
  icon: LucideIcon
  /** Whether a (locale-less) pathname belongs to this destination. */
  match: (pathname: string) => boolean
  /** Only offered when an AI model is configured. */
  requiresAi?: boolean
}

/** A module workspace: /studies/<program>/<module>[/...], but not the program settings. */
const MODULE_ROUTE = /^\/studies\/[^/]+\/(?!settings(?:\/|$))[^/]+/

/**
 * The five primary destinations, in order. The mobile TabBar and the
 * tablet/desktop rail both render this list.
 */
export const navItems: readonly NavItem[] = [
  { key: "today", href: "/", icon: Sun, match: (p) => p === "/" },
  {
    key: "courses",
    href: "/courses",
    icon: BookOpen,
    match: (p) => p === "/courses" || p.startsWith("/courses/") || MODULE_ROUTE.test(p),
  },
  {
    key: "plan",
    href: "/plan",
    icon: CalendarDays,
    match: (p) => p === "/plan" || p.startsWith("/plan/") || p.startsWith("/calendar"),
  },
  {
    key: "insights",
    href: "/insights",
    icon: ChartColumn,
    match: (p) => p === "/insights" || p.startsWith("/insights/"),
  },
  {
    key: "ask",
    href: "/ai",
    icon: Sparkles,
    match: (p) => p === "/ai" || p.startsWith("/ai/"),
    requiresAi: true,
  },
]

export function visibleNavItems(aiAvailable: boolean): NavItem[] {
  return navItems.filter((item) => aiAvailable || !item.requiresAi)
}

export type MoreLink = {
  key: "history" | "thesis" | "settings" | "admin"
  href: string
  icon: LucideIcon
  adminOnly?: boolean
  match: (pathname: string) => boolean
}

/** Links behind the avatar ("More"). Theme, language, sign out and version are added by the menu. */
export const moreLinks: readonly MoreLink[] = [
  {
    key: "history",
    href: "/studies",
    icon: GraduationCap,
    match: (p) => p === "/studies" || /^\/studies\/[^/]+\/settings/.test(p),
  },
  { key: "thesis", href: "/thesis", icon: ScrollText, match: (p) => p.startsWith("/thesis") },
  { key: "settings", href: "/settings", icon: Settings, match: (p) => p.startsWith("/settings") },
  {
    key: "admin",
    href: "/admin",
    icon: Shield,
    adminOnly: true,
    match: (p) => p.startsWith("/admin"),
  },
]
