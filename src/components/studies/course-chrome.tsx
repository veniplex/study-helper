"use client"

import * as React from "react"
import { usePathname } from "@/i18n/navigation"
import { isFocusedRoute } from "@/config/focus-routes"

/**
 * Renders the course header and tabs (built on the server and passed in) except in
 * focused flows such as a deck study or a quiz run, where the page is one centred
 * column. A server layout cannot see the pathname, so this small client gate does.
 *
 * `header` is the course's TopBar title. A sub-page can set its own title (a topic) and
 * clears it when it leaves, so the course title is re-applied on every navigation by
 * keying it with the pathname.
 */
export function CourseChrome({
  header,
  children,
}: {
  header: React.ReactNode
  children: React.ReactNode
}) {
  const pathname = usePathname()
  if (isFocusedRoute(pathname)) return null
  return (
    <>
      <React.Fragment key={pathname}>{header}</React.Fragment>
      {children}
    </>
  )
}
