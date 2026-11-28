/**
 * Bounded zip reading. `fflate.unzipSync` inflates every entry before anyone can
 * look at a limit, so a few kilobytes of zip bomb exhaust the process memory.
 * This helper works in two passes:
 *
 * 1. `unzipSync` with a `filter` that never accepts anything: it only walks the
 *    central directory (no entry is inflated) and enforces the entry-count and
 *    declared-size limits, so an honest bomb is rejected for free.
 * 2. A streaming `Unzip` over the entries that passed, fed in small slices and
 *    counting the bytes that actually come out. The sizes in a zip header are
 *    attacker-controlled, so a header that lies about its size is still
 *    stopped, at the limit plus at most one slice's worth of inflated data.
 *
 * Only the entries `include` accepts are ever inflated. Pure (no I/O), so it is
 * unit-testable and shared by the office extractors and the zip unpack job.
 */
import { Unzip, UnzipInflate, unzipSync } from "fflate"

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ZipLimitError"
  }
}

export type ZipLimits = {
  /** Maximum number of entries that count toward the limit. */
  maxEntries: number
  /** Maximum total uncompressed bytes of the entries that are extracted. */
  maxTotalBytes: number
  /** Maximum uncompressed bytes of a single extracted entry. */
  maxEntryBytes: number
}

/** Limits for OOXML containers: a few XML parts, never gigabytes. */
export const OFFICE_ZIP_LIMITS: ZipLimits = {
  maxEntries: 5_000,
  maxTotalBytes: 512 * 1024 * 1024,
  maxEntryBytes: 256 * 1024 * 1024,
}

export type SafeUnzipOptions = {
  limits: ZipLimits
  /** Which entries to inflate. Default: all files. Directories never are. */
  include?: (name: string) => boolean
  /** Which entries count toward `maxEntries`. Default: all files. */
  countsTowardLimit?: (name: string) => boolean
}

/** Compressed bytes fed per step: bounds inflated memory per step (~1000:1 at most). */
const SLICE = 16 * 1024

const isDirectory = (name: string) => name.endsWith("/")

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!
  const out = new Uint8Array(size)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}

/**
 * Walks the central directory only (nothing is inflated) and enforces the entry
 * count and declared-size limits. Returns the names of the entries that
 * `include` accepts.
 */
export function inspectZip(data: Uint8Array, opts: SafeUnzipOptions): Set<string> {
  const { limits } = opts
  const include = opts.include ?? (() => true)
  const counts = opts.countsTowardLimit ?? (() => true)
  const accepted = new Set<string>()
  let entries = 0
  let declaredTotal = 0
  unzipSync(data, {
    filter(file) {
      if (isDirectory(file.name)) return false
      if (counts(file.name) && ++entries > limits.maxEntries) {
        throw new ZipLimitError("Archive contains too many files")
      }
      if (!include(file.name)) return false
      if (file.originalSize > limits.maxEntryBytes) {
        throw new ZipLimitError(`Archive entry too large when uncompressed: ${file.name}`)
      }
      declaredTotal += file.originalSize
      if (declaredTotal > limits.maxTotalBytes) {
        throw new ZipLimitError("Archive exceeds the maximum uncompressed size")
      }
      accepted.add(file.name)
      return false
    },
  })
  return accepted
}

export function safeUnzip(data: Uint8Array, opts: SafeUnzipOptions): Record<string, Uint8Array> {
  const { limits } = opts
  const accepted = inspectZip(data, opts)
  if (accepted.size === 0) return {}

  // Pass 2: inflate the accepted entries, counting what really comes out.
  const out: Record<string, Uint8Array> = {}
  let failure = null as Error | null
  let actualTotal = 0
  const unzip = new Unzip((file) => {
    if (failure || !accepted.has(file.name)) return
    const chunks: Uint8Array[] = []
    let size = 0
    file.ondata = (err, chunk, final) => {
      if (failure) return
      if (err) {
        failure = err
        return
      }
      size += chunk.length
      actualTotal += chunk.length
      if (size > limits.maxEntryBytes || actualTotal > limits.maxTotalBytes) {
        failure = new ZipLimitError("Archive exceeds the maximum uncompressed size")
        file.terminate()
        return
      }
      chunks.push(chunk)
      if (final) out[file.name] = concat(chunks, size)
    }
    file.start()
  })
  unzip.register(UnzipInflate)

  if (data.length === 0) return out
  for (let i = 0; i < data.length && !failure; i += SLICE) {
    unzip.push(data.subarray(i, i + SLICE), i + SLICE >= data.length)
  }
  if (failure) throw failure
  return out
}
