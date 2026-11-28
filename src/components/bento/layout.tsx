import * as React from "react"

import { cn } from "@/lib/utils"

/* Page and grid ------------------------------------------------------------- */

/** Max content width (1200px) with the README's space-4 side padding. */
export function BentoPage({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("bp-page", className)} {...props} />
}

/**
 * Responsive bento grid: 2 columns on phones, 4 from 768px, 6 from 1200px, space-3 gap.
 * Children size themselves with Tile's `span`; a span larger than the current column
 * count is clamped to it.
 */
export function BentoGrid({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("bp-grid", className)} {...props} />
}

export type Span = 1 | 2 | 3 | 4 | 5 | 6 | "full"

const spanClass = (span: Span | undefined) => (span === undefined ? undefined : `bp-col-${span}`)

/** Span helper for non-Tile grid children (a List, a Banner, a Table). */
export function GridItem({
  span,
  rowSpan,
  className,
  ...props
}: React.ComponentProps<"div"> & { span?: Span; rowSpan?: 2 }) {
  return <div className={cn(spanClass(span), rowSpan === 2 && "bp-row-2", className)} {...props} />
}

/* Tile ---------------------------------------------------------------------- */

export type TileTone = "surface" | "inverse" | "lilac" | "mint" | "peach" | "sky" | "lemon" | "rose"

const toneClass: Record<TileTone, string | undefined> = {
  surface: undefined,
  inverse: "bp-tile--inverse",
  lilac: "bp-tile--lilac",
  mint: "bp-tile--mint",
  peach: "bp-tile--peach",
  sky: "bp-tile--sky",
  lemon: "bp-tile--lemon",
  rose: "bp-tile--rose",
}

export type TileProps = Omit<React.ComponentProps<"section">, "ref"> & {
  tone?: TileTone
  /** Columns in the responsive grid; "full" spans every column. */
  span?: Span
  /** Render another element: "a", or a router Link together with href. Defaults to section. */
  as?: React.ElementType
  href?: string
}

/**
 * The building block of every screen: a rounded colour field holding one idea.
 * One inverse tile per screen, at most three pastel tones; no borders or shadows.
 */
export function Tile({ tone = "surface", span, as, href, className, ...props }: TileProps) {
  const Comp: React.ElementType = as ?? (href ? "a" : "section")
  return (
    <Comp
      href={href}
      className={cn("bp-tile", toneClass[tone], spanClass(span), className)}
      {...props}
    />
  )
}

export function TileEyebrow({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("bp-tile__eyebrow", className)} {...props} />
}

/** The big number. `xl` is for the one hero value per screen. */
export function TileValue({
  xl,
  className,
  ...props
}: React.ComponentProps<"div"> & { xl?: boolean }) {
  return <div className={cn("bp-tile__value", xl && "bp-tile__value--xl", className)} {...props} />
}

export function TileTitle({
  as: Comp = "h2",
  className,
  ...props
}: React.ComponentProps<"h2"> & { as?: React.ElementType }) {
  return <Comp className={cn("bp-tile__title m-0", className)} {...props} />
}

export function TileMeta({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("bp-tile__meta", className)} {...props} />
}

/** The three decorative dots (lilac, mint, peach). */
export function Dots({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("bp-dots", className)} aria-hidden="true" {...props}>
      <span />
      <span />
      <span />
    </div>
  )
}

/* TopBar -------------------------------------------------------------------- */

type TopBarProps = {
  title: React.ReactNode
  /** Small line above the title; on sub-screens the parent name. */
  eyebrow?: React.ReactNode
  /** Optional leading element, usually an IconButton back button. Top-level screens have none. */
  back?: React.ReactNode
  /** Optional trailing element, for example an Avatar. */
  trailing?: React.ReactNode
  /** Element for the title. h1 by default; use "p" when the page below carries its own h1. */
  titleAs?: "h1" | "p"
  className?: string
}

/** Screen header. The title is the page's h1 unless `titleAs` says otherwise. */
export function TopBar({ title, eyebrow, back, trailing, titleAs: Title = "h1", className }: TopBarProps) {
  return (
    <header className={cn("bp-topbar", className)}>
      {back}
      <div className="bp-topbar__titles">
        {eyebrow && <div className="bp-topbar__eyebrow">{eyebrow}</div>}
        <Title className="bp-topbar__title">{title}</Title>
      </div>
      {trailing}
    </header>
  )
}

/* TabBar -------------------------------------------------------------------- */

export type TabBarItem = {
  href: string
  label: React.ReactNode
  icon?: React.ReactNode
  current?: boolean
}

type TabBarProps = {
  items: TabBarItem[]
  /** Accessible name of the navigation landmark. */
  label?: string
  /** Link component for client-side navigation, for example next/link. Defaults to a. */
  linkAs?: React.ElementType
  className?: string
}

/** Floating pill navigation for the main areas. aria-current="page" marks the current one. */
export function TabBar({ items, label = "Main", linkAs: Link = "a", className }: TabBarProps) {
  return (
    <nav aria-label={label} className={cn("bp-tabbar", className)}>
      {items.map((item, i) => (
        <Link
          key={`${i}-${item.href}`}
          href={item.href}
          className="bp-tabbar__item"
          aria-current={item.current ? "page" : undefined}
        >
          {item.icon}
          {item.label}
        </Link>
      ))}
    </nav>
  )
}

/* List ---------------------------------------------------------------------- */

/** A neutral tile holding rows of the same kind. */
export function List({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("bp-list", className)} {...props} />
}

type RowProps = Omit<React.ComponentProps<"div">, "title"> & {
  title: React.ReactNode
  sub?: React.ReactNode
  /** Trailing element: a Badge, a switch, or RowTrail text. */
  trail?: React.ReactNode
  /** Rows that navigate render a link; rows with a control are plain divs. */
  href?: string
  as?: React.ElementType
}

/** One 60px row: title, optional sub line and one trailing element. */
export function Row({ title, sub, trail, href, as, className, ...props }: RowProps) {
  const Comp: React.ElementType = as ?? (href ? "a" : "div")
  return (
    <Comp href={href} className={cn("bp-row", className)} {...props}>
      <span className="bp-row__text">
        <span className="bp-row__title">{title}</span>
        {sub && <span className="bp-row__sub">{sub}</span>}
      </span>
      {trail}
    </Comp>
  )
}

/** Accent text for the trailing end of a Row ("35 min"). */
export function RowTrail({ className, ...props }: React.ComponentProps<"span">) {
  return <span className={cn("bp-row__trail", className)} {...props} />
}
