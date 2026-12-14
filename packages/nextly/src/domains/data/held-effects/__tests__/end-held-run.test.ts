/**
 * A run's end hands on what its writes held: one `data.imported` webhook
 * event with the counts and the run's id, through the outbox's own gate and
 * without what opts out of webhooks, and one job to finish the rest. A run
 * that wrote nothing hands on nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { DATA_RUNS_TABLE } from "../../../../schemas/data-runs/table-name";
import { HELD_WRITES_TABLE } from "../../../../schemas/held-writes/table-name";
import {
  refreshEndpointPresence,
  resetWebhookActivation,
  setEndpointPresenceRefresher,
  setWebhookAuditEnabled,
} from "../../../webhooks/recording-activation";
import {
  resetWebhookRecordingPolicy,
  setWebhookRecording,
} from "../../../webhooks/recording-policy";
import { endHeldRun, HELD_RELEASE_JOB, heldRunEffects } from "../end-held-run";

afterEach(() => {
  resetWebhookRecordingPolicy();
  resetWebhookActivation();
});

type Row = { scopeKind: string; scopeSlug: string; action: string };

/** The ending transaction: the run's held rows and its record, and what it inserts. */
function endingTx(
  held: Row[],
  run: {
    kind: string;
    startedBy: string | null;
    onBehalfOf: string | null;
  } | null = {
    kind: "import",
    startedBy: "starter",
    onBehalfOf: "person-1",
  }
) {
  const insert = vi.fn(
    async (_table: string, _row: Record<string, unknown>) => ({})
  );
  const tx = {
    select: vi.fn(async (table: string, options?: { offset?: number }) =>
      table === HELD_WRITES_TABLE && (options?.offset ?? 0) === 0 ? held : []
    ),
    selectOne: vi.fn(async (table: string) =>
      table === DATA_RUNS_TABLE ? run : null
    ),
    insert,
  } as unknown as TransactionContext;
  const inserted = (table: string) =>
    insert.mock.calls.filter(([into]) => into === table).map(([, row]) => row);
  return { tx, inserted };
}

const HELD: Row[] = [
  { scopeKind: "collection", scopeSlug: "posts", action: "created" },
  { scopeKind: "collection", scopeSlug: "posts", action: "updated" },
  { scopeKind: "collection", scopeSlug: "submissions", action: "created" },
  { scopeKind: "single", scopeSlug: "home", action: "updated" },
];

describe("endHeldRun", () => {
  it("records one data.imported event with the counts and the run's id, without what opts out, and queues the job with everything", async () => {
    setWebhookAuditEnabled(true);
    setWebhookRecording("collection", "submissions", false);
    const { tx, inserted } = endingTx(HELD);

    await endHeldRun(tx, "run-1", "finished");

    const events = inserted("nextly_events");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "data.imported",
      resource_kind: "run",
      resource_id: "run-1",
    });
    expect(JSON.parse(String(events[0]?.payload))).toMatchObject({
      type: "data.imported",
      resource: { kind: "run", id: "run-1" },
      actor: { type: "user", id: "person-1" },
      data: {
        runId: "run-1",
        kind: "import",
        outcome: "finished",
        collections: { posts: { created: 1, updated: 1 } },
        singles: { home: { created: 0, updated: 1 } },
      },
    });
    const jobs = inserted("nextly_jobs");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ slug: HELD_RELEASE_JOB });
    // The job is told everything the run wrote, opted out or not: the
    // cached reads and the plugins' bookkeeping are the site's own.
    expect(JSON.stringify(jobs[0])).toContain("submissions");
  });

  it("records no event where nothing would read it, and still queues the job", async () => {
    // No endpoint, read as the gate reads it, and the audit trail off.
    setEndpointPresenceRefresher(() => Promise.resolve(false));
    await refreshEndpointPresence();
    const { tx, inserted } = endingTx(HELD);
    await endHeldRun(tx, "run-1", "finished");
    expect(inserted("nextly_events")).toEqual([]);
    expect(inserted("nextly_jobs")).toHaveLength(1);
  });

  it("records no event for a run that wrote only what opts out of webhooks", async () => {
    setWebhookAuditEnabled(true);
    setWebhookRecording("collection", "submissions", false);
    const { tx, inserted } = endingTx([
      { scopeKind: "collection", scopeSlug: "submissions", action: "created" },
    ]);
    await endHeldRun(tx, "run-1", "finished");
    expect(inserted("nextly_events")).toEqual([]);
    expect(inserted("nextly_jobs")).toHaveLength(1);
  });

  it("hands on nothing for a run that wrote nothing", async () => {
    setWebhookAuditEnabled(true);
    const { tx, inserted } = endingTx([]);
    await endHeldRun(tx, "run-1", "finished");
    expect(inserted("nextly_events")).toEqual([]);
    expect(inserted("nextly_jobs")).toEqual([]);
  });

  it("ends a cancelled run as cancelled, naming the system where the run names no one", async () => {
    setWebhookAuditEnabled(true);
    const { tx, inserted } = endingTx(HELD.slice(0, 1), {
      kind: "restore",
      startedBy: null,
      onBehalfOf: null,
    });
    await heldRunEffects.endEarly("run-2", tx);
    expect(
      JSON.parse(String(inserted("nextly_events")[0]?.payload))
    ).toMatchObject({
      actor: { type: "system" },
      data: { runId: "run-2", kind: "restore", outcome: "cancelled" },
    });
  });
});
