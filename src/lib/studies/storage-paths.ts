import { sidecarPathFor } from "@/lib/ingest/sidecar-path"

/** The stored-file columns a material can own on disk. */
export type MaterialPaths = { storagePath: string | null; textStoragePath: string | null }

/**
 * Flattens a set of material rows into the list of storage objects they own —
 * the original file blob, the extracted-text blob and its structured-extraction sidecar. Pure and DB-free so
 * the collection logic is unit-testable; the DB query lives in `orphan-cleanup`.
 */
export function collectStoragePaths(rows: MaterialPaths[]): string[] {
  const paths: string[] = []
  for (const row of rows) {
    if (row.storagePath) paths.push(row.storagePath)
    if (row.textStoragePath) {
      paths.push(row.textStoragePath)
      // The structured-extraction sidecar lives next to the text file.
      paths.push(sidecarPathFor(row.textStoragePath))
    }
  }
  return paths
}
