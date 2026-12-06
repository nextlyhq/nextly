/**
 * How a job keeps who retried or cancelled it, and when: a short JSON list on
 * the row, the latest last. A leaf with no database or auth imports, so the
 * runner, the list and the person actions read it the same way.
 *
 * @module domains/jobs/job-person-action-record
 */

import { z } from "zod";

/** The most person actions a job keeps: the latest, newest last. */
const MAX_PERSON_ACTIONS = 10;

const personActionSchema = z.object({
  action: z.enum(["retry", "cancel"]),
  /** When, as an ISO-8601 instant. */
  at: z.string(),
  /**
   * Who: a person or an API key, by id, with the name they had then (a
   * person's name, else their email; a key's label). `null` for the site's
   * own code, which names nobody.
   */
  by: z
    .object({
      type: z.enum(["user", "apiKey"]),
      id: z.string().nullable(),
      name: z.string().nullable(),
    })
    .nullable(),
});

/** One person's Retry or Cancel of a job, as the job keeps it. */
export type JobPersonAction = z.infer<typeof personActionSchema>;

/**
 * The person actions stored on a job, oldest first. Text that is not a list
 * of them, which nothing writes, reads as none rather than failing the read
 * of the job.
 */
export function readPersonActions(stored: string | null): JobPersonAction[] {
  if (stored === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  const list = z.array(personActionSchema).safeParse(parsed);
  return list.success ? list.data : [];
}

/** Whether a person ever retried this job after it failed for good. */
export function wasRetried(stored: string | null): boolean {
  return readPersonActions(stored).some(entry => entry.action === "retry");
}

/** The job's person actions with one more, as the text the job stores. */
export function withPersonAction(
  stored: string | null,
  action: JobPersonAction["action"],
  by: JobPersonAction["by"],
  now: Date
): string {
  const next = [
    ...readPersonActions(stored),
    { action, at: now.toISOString(), by },
  ];
  return JSON.stringify(next.slice(-MAX_PERSON_ACTIONS));
}

/** The latest person action on the job, if any. */
export function lastPersonAction(
  stored: string | null
): JobPersonAction | undefined {
  return readPersonActions(stored).at(-1);
}
