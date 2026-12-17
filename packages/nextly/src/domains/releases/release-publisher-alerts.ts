/**
 * The job that gives a stopped or overdue release's alert to everyone who may
 * publish releases.
 *
 * The change that stops a release, finds it overdue or runs it late records
 * the creator's alert in its own transaction, which holds the release's row
 * locks, and queues this job in that same transaction, so the publishers are
 * told whenever the change commits and never when it rolls back. The job
 * then reads who may publish releases and records each one's alert, with its
 * email job, a chunk of people per transaction, none holding the release's
 * lock: however many publishers a site has, neither the change that reports
 * the problem nor one that sorts the release waits on this fan-out. Last, one
 * short transaction takes the release's row lock and fixes these alerts if
 * the stop or miss they report was sorted meanwhile.
 *
 * Once per occurrence, per person: a person who has the alert already is left
 * as they are, so a second run of the job, or two running at once, adds no
 * second alert and no second email. Publishers are told within the next jobs
 * pass; the creator at once.
 *
 * @module domains/releases/release-publisher-alerts
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { JsonValue } from "../../direct-api/types/jobs";
import { defineJob, type JobDefinition } from "../jobs/job-registry";
import { enqueueInTransaction } from "../jobs/jobs-repository";

import type { ReleasesRepository } from "./releases-repository";

/** The registered slug. Stated once so the writer and the registry agree. */
export const RELEASE_PUBLISHER_ALERTS_JOB = "releases:publisher-alerts";

/** The release alerts this job can give, by their kind's key. */
export type ReleaseAlertKey = "releases.stopped" | "releases.overdue";

/**
 * What the job is given: which alert, about which release and occurrence,
 * with the snapshot the change recorded for the creator, so every person's
 * alert says the same.
 */
export type ReleasePublisherAlertsInput = {
  kind: ReleaseAlertKey;
  releaseId: string;
  occurrence: string;
  data: JsonValue;
  /** What a repeat of an alert a person already has does. */
  onRepeat: "replace" | "keep";
};

/**
 * Queue the job in the transaction of the change being reported, so it
 * exists only if the change commits. Acts as nobody: it names its people
 * itself.
 */
export async function enqueueReleasePublisherAlerts(
  tx: Pick<TransactionContext, "insert">,
  input: ReleasePublisherAlertsInput,
  now: Date
): Promise<void> {
  await enqueueInTransaction(tx, {
    slug: RELEASE_PUBLISHER_ALERTS_JOB,
    input,
    runAt: null,
    runAsUserId: null,
    now,
  });
}

/**
 * A snapshot as stored JSON: the value itself where it is one, `undefined`
 * where any part of it is not (a function, a date, a symbol). Fields left
 * `undefined` are dropped, as `JSON.stringify` drops them.
 */
export function asJson(value: unknown): JsonValue | undefined {
  if (isJsonScalar(value)) return value;
  if (Array.isArray(value)) return jsonArray(value);
  if (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return jsonObject(value);
  }
  return undefined;
}

/** A value JSON holds as it is: text, a finite number, a boolean or null. */
function isJsonScalar(
  value: unknown
): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** {@link asJson} of each item, or `undefined` if any item is not JSON. */
function jsonArray(value: readonly unknown[]): JsonValue[] | undefined {
  const items: JsonValue[] = [];
  for (const item of value) {
    const json = asJson(item);
    if (json === undefined) return undefined;
    items.push(json);
  }
  return items;
}

/**
 * {@link asJson} of each field, leaving out the ones that are `undefined`,
 * or `undefined` if any other field is not JSON.
 */
function jsonObject(value: object): { [key: string]: JsonValue } | undefined {
  const out: { [key: string]: JsonValue } = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const json = asJson(item);
    if (json === undefined) return undefined;
    out[key] = json;
  }
  return out;
}

/** Whether a stored input is one this job can act on. */
function isInput(input: unknown): input is ReleasePublisherAlertsInput {
  if (typeof input !== "object" || input === null) return false;
  const row = input as Record<string, unknown>;
  return (
    (row.kind === "releases.stopped" || row.kind === "releases.overdue") &&
    typeof row.releaseId === "string" &&
    typeof row.occurrence === "string" &&
    "data" in row &&
    (row.onRepeat === "replace" || row.onRepeat === "keep")
  );
}

/**
 * The job, telling through `repository`, the install's wired one, whose
 * publisher lookup reads the same database. A row whose input is not one this
 * job wrote names nothing to tell, and ends.
 */
export function createReleasePublisherAlertsJob(
  repository: () => ReleasesRepository
): JobDefinition<ReleasePublisherAlertsInput> {
  return defineJob<ReleasePublisherAlertsInput>({
    slug: RELEASE_PUBLISHER_ALERTS_JOB,
    handler: async input => {
      if (!isInput(input)) return;
      await repository().tellPublishers(input);
    },
  });
}
