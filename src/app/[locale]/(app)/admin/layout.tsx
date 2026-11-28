import { getTranslations } from "next-intl/server"
import { requireAdmin } from "@/lib/auth/session"
import { PageHeader } from "@/components/layout/page-header"
import { AdminNav } from "@/components/admin/admin-nav"

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdmin()
  const t = await getTranslations("admin")

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <PageHeader title={t("title")} />
      <AdminNav />
      {children}
    </div>
  )
}
