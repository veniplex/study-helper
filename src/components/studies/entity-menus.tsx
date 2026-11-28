"use client"

import * as React from "react"
import { useRouter } from "@/i18n/navigation"
import { deleteModule, deleteSemester } from "@/app/[locale]/(app)/studies/actions"
import type { ModuleStatus } from "@/db/schema/studies"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { ModuleDialog } from "@/components/studies/module-dialog"
import { RowMenu } from "@/components/studies/row-menu"
import { SemesterDialog } from "@/components/studies/semester-dialog"

/** Edit and delete for a course tile. The tile itself is a link, so the menu sits beside it. */
export function CourseMenu({
  semesterId,
  module,
  className,
}: {
  semesterId: string
  module: {
    id: string
    name: string
    code: string | null
    ects: number | null
    instructor: string | null
    status: ModuleStatus
    icon: string | null
    color: string | null
  }
  className?: string
}) {
  const router = useRouter()
  const [editOpen, setEditOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)
  return (
    <>
      <RowMenu
        label={module.name}
        className={className}
        onEdit={() => setEditOpen(true)}
        onDelete={() => setDeleteOpen(true)}
      />
      <ModuleDialog
        semesterId={semesterId}
        module={module}
        open={editOpen}
        onOpenChange={setEditOpen}
      />
      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        label={module.name}
        onConfirm={async () => {
          await deleteModule(module.id)
          router.refresh()
        }}
      />
    </>
  )
}

/** Edit and delete for a semester heading. */
export function SemesterMenu({
  programId,
  semester,
}: {
  programId: string
  semester: { id: string; name: string; startDate: string | null; endDate: string | null }
}) {
  const router = useRouter()
  const [editOpen, setEditOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)
  return (
    <>
      <RowMenu
        label={semester.name}
        onEdit={() => setEditOpen(true)}
        onDelete={() => setDeleteOpen(true)}
      />
      <SemesterDialog
        programId={programId}
        semester={semester}
        open={editOpen}
        onOpenChange={setEditOpen}
      />
      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        label={semester.name}
        onConfirm={async () => {
          await deleteSemester(semester.id)
          router.refresh()
        }}
      />
    </>
  )
}
