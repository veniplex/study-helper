/**
 * Where the structured extraction (segments JSON) of a material lives: next to
 * its plain-text file, at a path derived from it. Pure, so code that only lists
 * storage objects (orphan cleanup) can use it without the storage layer.
 */
export const SIDECAR_SUFFIX = ".segments.json"

export function sidecarPathFor(textStoragePath: string): string {
  return `${textStoragePath}${SIDECAR_SUFFIX}`
}
