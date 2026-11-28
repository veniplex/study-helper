import "server-only"
import { createHash } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { db } from "@/db"
import { material } from "@/db/schema"
import { deleteFile, fileStream, safeInlineMime, saveFile } from "@/lib/storage"
import { findOrCreateFolderPath } from "@/lib/materials/folders"
import { assertStorageWithinLimit } from "@/lib/materials/usage"
import {
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_TOTAL_BYTES,
  isImportableEntryPath,
  mimeFromName,
  planZipEntries,
} from "@/lib/materials/paths"
import { safeUnzip } from "@/lib/ingest/zip"

export type UnpackZipPayload = {
  userId: string
  moduleId: string
  parentFolderId: string | null
  zipStoragePath: string
  zipName: string
}

/** Reads a stored file fully into a Buffer. */
async function readStored(storagePath: string): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  const reader = (await fileStream(storagePath)).getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/**
 * Expands an uploaded zip into individual materials, preserving its internal
 * folder structure under a folder named after the archive. Enqueues embedding
 * for each extracted file, then deletes the temporary zip blob. Guards against
 * zip-slip, dotfiles, and oversized/too-many-entry archives (via
 * `planZipEntries`).
 */
export async function unpackZip(payload: UnpackZipPayload): Promise<void> {
  const { userId, moduleId, parentFolderId, zipStoragePath, zipName } = payload
  try {
    const buffer = await readStored(zipStoragePath)
    // Entry count and declared sizes are checked against the central directory
    // before anything is inflated, and the real output is counted while inflating
    // (a header can lie), so a zip bomb is refused instead of exhausting memory.
    const entries = safeUnzip(new Uint8Array(buffer), {
      limits: {
        maxEntries: DEFAULT_MAX_ENTRIES,
        maxTotalBytes: DEFAULT_MAX_TOTAL_BYTES,
        maxEntryBytes: DEFAULT_MAX_TOTAL_BYTES,
      },
      include: isImportableEntryPath,
      countsTowardLimit: isImportableEntryPath,
    })
    const plan = planZipEntries(entries)

    const rootName = zipName.replace(/\.zip$/i, "") || "archive"
    const rootFolderId = await findOrCreateFolderPath(userId, moduleId, [rootName], parentFolderId)

    const { enqueueEmbedMaterial } = await import("@/lib/jobs")

    for (const entry of plan) {
      try {
        await assertStorageWithinLimit(userId, entry.data.byteLength)
      } catch {
        console.warn(`[unpack-zip] storage quota reached; stopping unpack of ${zipName}`)
        break
      }
      const contentHash = createHash("sha256").update(entry.data).digest("hex")
      // Skip an identical file already present in this module (incremental reuse).
      const duplicate = await db.query.material.findFirst({
        where: and(
          eq(material.userId, userId),
          eq(material.moduleId, moduleId),
          eq(material.contentHash, contentHash)
        ),
        columns: { id: true },
      })
      if (duplicate) continue

      const folderId = await findOrCreateFolderPath(userId, moduleId, entry.segments, rootFolderId)
      const storagePath = await saveFile(userId, entry.name, Buffer.from(entry.data))
      const [created] = await db
        .insert(material)
        .values({
          userId,
          moduleId,
          kind: "file",
          name: entry.name,
          storagePath,
          mimeType: safeInlineMime(mimeFromName(entry.name)),
          sizeBytes: entry.data.byteLength,
          contentHash,
          folderId,
          extractionStatus: "pending",
        })
        .returning({ id: material.id })
      try {
        // INSERT ... returning() yields exactly one row unless it throws.
        await enqueueEmbedMaterial(created!.id)
      } catch (error) {
        console.error("[unpack-zip] failed to enqueue embedding", error)
      }
    }
  } catch (error) {
    // The archive isn't kept as its own material, so a failed unpack would
    // otherwise vanish silently (retryLimit 0). Record a failed material row
    // for the archive so the materials list badge + detail banner (E1) surface
    // the reason to the user.
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[unpack-zip] failed to unpack ${zipName}`, error)
    try {
      await db.insert(material).values({
        userId,
        moduleId,
        kind: "file",
        name: zipName,
        mimeType: "application/zip",
        folderId: parentFolderId,
        extractionStatus: "failed",
        extractionError: `Could not unpack archive: ${message}`,
      })
    } catch (insertError) {
      console.error("[unpack-zip] failed to record unpack error", insertError)
    }
  } finally {
    // Discard the temporary archive regardless of outcome.
    await deleteFile(zipStoragePath)
  }
}
