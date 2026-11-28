/**
 * 1.x → 2.0 data migration. Never triggered automatically: enqueue it per user
 * (see src/lib/jobs/v2-migration.ts) or run `runV2Migration` directly.
 */
export {
  runV2Migration,
  getV2MigrationStatus,
  V2_MIGRATION_STEPS,
  DEFAULT_BATCH_SIZE,
  type RunV2MigrationOptions,
  type V2MigrationReport,
  type V2MigrationStatusReport,
} from "./run"
export { MigrationMismatchError, legacyAnswerScore } from "./steps"
