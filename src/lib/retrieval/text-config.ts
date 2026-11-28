/**
 * Postgres text-search configuration per course language.
 *
 * `material_chunk.content_tsv` is a STORED generated column built with the
 * 'german' configuration (schema/material-chunks.ts). Changing it would rewrite
 * the largest table, so it stays. Retrieval therefore picks the configuration
 * on the query side, per course (`module.language`):
 *
 * - `german` courses use the stored, GIN-indexed column as before.
 * - every other language builds the tsvector on the fly (`to_tsvector(cfg,
 *   content)`) for the chunks of that ONE course. That is correct stemming, but
 *   not indexed: it costs a scan of the course's leaf chunks (fine for a course,
 *   not for the whole library, so unscoped searches keep using 'german').
 *
 * Clean follow-up (not done here, needs a table rewrite or a background
 * backfill): one generated column + GIN index per configuration in use, or a
 * `content_tsv` that is filled per row from the material's language. Then the
 * on-the-fly branch below disappears.
 */

/** Postgres configs shipped with every PostgreSQL install. */
const POSTGRES_CONFIGS = [
  "danish",
  "dutch",
  "english",
  "finnish",
  "french",
  "german",
  "hungarian",
  "italian",
  "norwegian",
  "portuguese",
  "romanian",
  "russian",
  "spanish",
  "swedish",
  "turkish",
] as const

const BY_ISO: Record<string, (typeof POSTGRES_CONFIGS)[number]> = {
  da: "danish",
  nl: "dutch",
  en: "english",
  fi: "finnish",
  fr: "french",
  de: "german",
  hu: "hungarian",
  it: "italian",
  nb: "norwegian",
  nn: "norwegian",
  no: "norwegian",
  pt: "portuguese",
  ro: "romanian",
  ru: "russian",
  es: "spanish",
  sv: "swedish",
  tr: "turkish",
}

export type TextSearchConfig = (typeof POSTGRES_CONFIGS)[number] | "simple"

/** The config the stored `content_tsv` column was built with. */
export const STORED_TSV_CONFIG: TextSearchConfig = "german"

/**
 * Maps a BCP-47 / ISO language code ("de", "en-GB", "pt_BR", "German") to a
 * Postgres config; unknown or missing languages fall back to `simple` (no
 * stemming, no stop words: exact-term matching, which is always safe).
 */
export function textSearchConfigFor(language: string | null | undefined): TextSearchConfig {
  if (!language) return "simple"
  const code = language.trim().toLowerCase().split(/[-_]/)[0] ?? ""
  if (BY_ISO[code]) return BY_ISO[code]
  const byName = POSTGRES_CONFIGS.find((c) => c === code)
  return byName ?? "simple"
}
