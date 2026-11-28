import { redirect } from "@/i18n/navigation"

/**
 * The old program overview page was folded into Insights'
 * grades and semesters section — redirect old links there.
 */
export default async function ProgramPage({
  params,
}: {
  params: Promise<{ programId: string; locale: string }>
}) {
  const { locale } = await params
  redirect({ href: "/insights", locale })
}
