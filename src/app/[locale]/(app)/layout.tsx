import { requireSession } from "@/lib/auth/session"
import { listAvailableModels, resolveModelForUser } from "@/lib/ai/registry"
import { getAppName } from "@/lib/settings"
import { getStudyContext } from "@/lib/studies/context"
import { getUpdateStatus } from "@/lib/update-check"
import { PageContextProvider } from "@/components/ai/page-context"
import { AppShell, type RailCourses } from "@/components/layout/app-shell"

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession()
  const isAdmin = session.user.role === "admin"
  const [context, { models }, initialModel, appName, updateStatus] = await Promise.all([
    getStudyContext(session.user.id),
    listAvailableModels(),
    resolveModelForUser(session.user.id),
    getAppName(),
    isAdmin ? getUpdateStatus() : null,
  ])
  const aiAvailable = models.length > 0
  const user = {
    name: session.user.name,
    email: session.user.email,
    image: session.user.image,
    isAdmin,
  }
  // All modules of the active program (incl. thesis modules), not just the
  // current semester — the chat and the timer can be assigned to any of them.
  const allModules = context.tree.flatMap((s) => s.modules.map((m) => ({ id: m.id, name: m.name })))
  const activeSemester = context.tree.find((s) => s.id === context.activeSemester?.id) ?? null
  const railCourses: RailCourses | null =
    context.activeProgram && activeSemester
      ? {
          programId: context.activeProgram.id,
          semesterName: activeSemester.name,
          modules: activeSemester.modules.map((m) => ({ id: m.id, name: m.name, icon: m.icon })),
        }
      : null

  return (
    <PageContextProvider>
      <AppShell
        user={user}
        appName={appName}
        aiAvailable={aiAvailable}
        railCourses={railCourses}
        models={models}
        initialModel={initialModel}
        modules={allModules}
        newRelease={
          updateStatus?.updateAvailable
            ? { version: updateStatus.latest!.latestVersion, url: updateStatus.latest!.htmlUrl }
            : null
        }
      >
        {children}
      </AppShell>
    </PageContextProvider>
  )
}
