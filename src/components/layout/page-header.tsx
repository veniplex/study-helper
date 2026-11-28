"use client"

import * as React from "react"

/**
 * What a page tells the shell's TopBar. Everything is optional: a page that sets
 * nothing gets the name of its section as title.
 */
export type PageHeaderState = {
  title?: string
  /** Small line above the title; on sub-screens the parent name. */
  eyebrow?: string
  /** Shows a back button that links here. */
  backHref?: string
  /** Accessible name of the back button. */
  backLabel?: string
}

type Ctx = {
  header: PageHeaderState | null
  setHeader: (header: PageHeaderState | null) => void
}

const PageHeaderCtx = React.createContext<Ctx | null>(null)

export function PageHeaderProvider({ children }: { children: React.ReactNode }) {
  const [header, setHeader] = React.useState<PageHeaderState | null>(null)
  const value = React.useMemo(() => ({ header, setHeader }), [header])
  return <PageHeaderCtx.Provider value={value}>{children}</PageHeaderCtx.Provider>
}

/** The header the current page asked for, or null. Read by the shell's TopBar. */
export function usePageHeaderState(): PageHeaderState | null {
  return React.useContext(PageHeaderCtx)?.header ?? null
}

/**
 * Drop this into a page (server or client) to set the TopBar's title, eyebrow and
 * back button. It renders nothing and resets when the page unmounts.
 */
export function PageHeader({ title, eyebrow, backHref, backLabel }: PageHeaderState) {
  const setHeader = React.useContext(PageHeaderCtx)?.setHeader
  React.useEffect(() => {
    if (!setHeader) return
    setHeader({ title, eyebrow, backHref, backLabel })
    return () => setHeader(null)
  }, [setHeader, title, eyebrow, backHref, backLabel])
  return null
}
