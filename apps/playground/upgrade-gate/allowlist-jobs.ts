/**
 * The upgrade operations a Stuck job's marks bring, kept beside the allowlist
 * (`./allowlist.ts`) rather than in it, which is already past the size a file
 * here is held to. Each dialect's spelling is an entry of its own, as there.
 */
import type { AllowedOperation } from "./catalog";

/**
 * Why the jobs table gains a stuck recurring job's marks: the fingerprint of
 * its last failure, when it became Stuck, and what was last reported and when.
 */
const JOB_STUCK_MARKS_ADDED =
  "The jobs table gains four nullable columns for a recurring job that keeps failing: the fingerprint of its last failed attempt, when it ran out of attempts and became Stuck, and the fingerprint last reported and when. Each is new and NULL on every job an installation already holds, which reads as never stuck and never reported, so nothing it held changes.";

/** The four nullable columns on `nextly_jobs`, as each dialect spells them. */
export const JOB_STUCK_MARK_OPERATIONS: readonly AllowedOperation[] = [
  ...["error_fingerprint", "alerted_fingerprint"].flatMap(
    (column): AllowedOperation[] => [
      {
        operation: `add column nextly_jobs.${column}: text null`,
        dialects: ["postgresql", "sqlite"],
        reason: JOB_STUCK_MARKS_ADDED,
      },
      {
        operation: `add column nextly_jobs.${column}: varchar(16) null collate utf8mb4_0900_ai_ci`,
        dialects: ["mysql"],
        reason: JOB_STUCK_MARKS_ADDED,
      },
    ]
  ),
  ...["stuck_since", "alerted_at"].flatMap((column): AllowedOperation[] => [
    {
      operation: `add column nextly_jobs.${column}: timestamp with time zone null`,
      dialects: ["postgresql"],
      reason: JOB_STUCK_MARKS_ADDED,
    },
    {
      operation: `add column nextly_jobs.${column}: datetime(3) null`,
      dialects: ["mysql"],
      reason: JOB_STUCK_MARKS_ADDED,
    },
    {
      operation: `add column nextly_jobs.${column}: integer null`,
      dialects: ["sqlite"],
      reason: JOB_STUCK_MARKS_ADDED,
    },
  ]),
];
