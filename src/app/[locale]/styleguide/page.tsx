import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { StyleguideView } from "./styleguide-view"

export const metadata: Metadata = {
  title: "Styleguide",
  robots: { index: false, follow: false },
}

// Visual acceptance surface of the Bento Pop design. Development only, and it needs
// no database or session: it sits outside the authenticated (app) group.
export default function StyleguidePage() {
  if (process.env.NODE_ENV === "production") notFound()
  return <StyleguideView />
}
