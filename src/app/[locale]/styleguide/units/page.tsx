import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { UnitsView } from "./units-view"

export const metadata: Metadata = {
  title: "Learning units",
  robots: { index: false, follow: false },
}

// Review surface of the learning unit renderer: every golden unit, playable, with a fake grader and
// an event log. Development only, like the styleguide it sits next to, and it needs no database or session.
export default function UnitsStyleguidePage() {
  if (process.env.NODE_ENV === "production") notFound()
  return <UnitsView />
}
