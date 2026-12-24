/**
 * `webhooks.prune`, the operation behind `nextly webhooks prune`, run through the one run path.
 * The pruning engine itself is covered by `domains/webhooks/prune.test.ts` and the retention
 * integration suite; here are the branches the operation owns: retention switched off answers
 * before any database is opened, a pass that deletes takes the data-loss consent (with this
 * release's grace for a run that cannot be asked), a dry run takes none and only reads, and each
 * pass is recorded as one system row, counted per table, naming the person where there was one.
 *
 * The consent cases are the ones the command kept before it moved onto the operation list, run
 * under its new name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setNonInteractive } from "../../../../domains/schema/migrate/can-prompt";
import type { OperationCleanupContext } from "../../../definition";
import { assembleOperationList, type OperationList } from "../../../list";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../../../run/approval";
import type { RunCaller } from "../../../run/request";
import { WEBHOOKS_OPERATIONS } from "../index";

/** What a pass is asked, as the operation hands it: a dry run, and whom to tell of each batch. */
interface PassOptions {
  dryRun?: boolean;
  onDeleted?: (table: string, rows: number) => void;
}

// The pass itself: what it was asked to do is read off its calls. A real pass tells of each batch
// it deletes as the batch commits, deliveries first, as the engine does.
const prunePass = vi.hoisted(() =>
  vi.fn(async (_deps: unknown, _policy: unknown, options?: PassOptions) => {
    if (options?.dryRun === false) {
      options.onDeleted?.("nextly_webhook_deliveries", 4);
      options.onDeleted?.("nextly_events", 3);
    }
    return {
      events: { webhook: 2, audit: 1 },
      deliveries: 4,
      batches: 3,
      truncated: false,
    };
  })
);
// The answer given at the terminal, and whether the question was asked.
const confirm = vi.hoisted(() => vi.fn(async () => false));
// The system run a pass records, as the audit domain is asked for it.
const recorded = vi.hoisted(() => ({
  opened: [] as unknown[],
  counts: [] as unknown[][],
  finished: [] as unknown[],
}));

vi.mock("@clack/prompts", () => ({
  confirm,
  isCancel: () => false,
}));

vi.mock("../../../../domains/webhooks/prune", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../domains/webhooks/prune")
  >()),
  pruneWebhookData: prunePass,
}));

vi.mock("../../../../domains/audit/system-run", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../domains/audit/system-run")
  >()),
  systemRunTargetFor: (adapter: unknown) => ({ adapter }),
  openSystemRun: (spec: unknown) => {
    recorded.opened.push(spec);
    return Promise.resolve({
      count: (...args: unknown[]) => recorded.counts.push(args),
    });
  },
  finishSystemRun: (_run: unknown, outcome: unknown) => {
    recorded.finished.push(outcome);
    return Promise.resolve();
  },
}));

/** A resolved retention policy, as the configuration loader gives it. */
const POLICY = {
  eventsMaxAgeMs: 30 * 24 * 60 * 60 * 1000,
  auditEventsMaxAgeMs: 90 * 24 * 60 * 60 * 1000,
  deliveriesMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  batchSize: 500,
  maxBatchesPerRun: 1,
  intervalMs: 60 * 60 * 1000,
};

/** The database and configuration a door hands the clean-up. */
function handed(policy: unknown): OperationCleanupContext {
  return {
    database: {
      select: () => Promise.resolve([]),
      delete: () => Promise.resolve(0),
    },
    config: { webhookRetention: policy },
  } as unknown as OperationCleanupContext;
}

const NO_ONE: RunCaller = { kind: "none" };

/** Ada, who holds the drain's grant. */
const ADA: RunCaller = {
  kind: "person",
  person: { id: "ada", name: "Ada" },
  holds: permission => Promise.resolve(permission === "update-webhooks"),
  isSuperAdmin: () => Promise.resolve(true),
};

let list: OperationList;
let stderr: string[];

/** One run of the operation, as the command line's door asks it. */
async function run(
  input: Record<string, unknown>,
  {
    dryRun = false,
    policy = POLICY as unknown,
    caller = NO_ONE,
  }: { dryRun?: boolean; policy?: unknown; caller?: RunCaller } = {}
) {
  const outcome = await list.run(
    {
      operation: "webhooks.prune",
      input,
      door: "local",
      caller,
      dryRun,
    },
    {
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      activity: { record: () => Promise.resolve() },
      cleanup: handed(policy),
    }
  );
  const error = outcome.error as
    | { code?: string; what?: string; next?: string }
    | undefined;
  return { outcome, error, said: stderr.join("") };
}

// A test worker's streams carry no `isTTY` of their own, so each run sets it
// and the original descriptor is put back after.
const ttyDescriptors = {
  stdin: Object.getOwnPropertyDescriptor(process.stdin, "isTTY"),
  stdout: Object.getOwnPropertyDescriptor(process.stdout, "isTTY"),
};

/** Sets both ends of the run to terminals, or not, until `restoreTerminal`. */
function terminal(attached: boolean) {
  for (const stream of [process.stdin, process.stdout]) {
    Object.defineProperty(stream, "isTTY", {
      value: attached,
      configurable: true,
    });
  }
}

function restoreTerminal() {
  for (const [stream, was] of [
    [process.stdin, ttyDescriptors.stdin],
    [process.stdout, ttyDescriptors.stdout],
  ] as const) {
    if (was) Object.defineProperty(stream, "isTTY", was);
    else delete (stream as { isTTY?: boolean }).isTTY;
  }
}

/** Whether the pass ran for real, deleting, rather than as a dry run. */
const deleted = () =>
  prunePass.mock.calls.some(
    call =>
      (call as unknown as [unknown, unknown, { dryRun?: boolean }])[2]
        ?.dryRun === false
  );

const NEXT_RELEASE =
  /next release needs --accept-data-loss \(or NEXTLY_ACCEPT_DATA_LOSS\)/;

describe("webhooks.prune", () => {
  let saved: { consent?: string; ci?: string };

  beforeEach(async () => {
    vi.clearAllMocks();
    recorded.opened.length = 0;
    recorded.counts.length = 0;
    recorded.finished.length = 0;
    list = await assembleOperationList({ core: WEBHOOKS_OPERATIONS });
    saved = {
      consent: process.env.NEXTLY_ACCEPT_DATA_LOSS,
      ci: process.env.CI,
    };
    delete process.env.NEXTLY_ACCEPT_DATA_LOSS;
    delete process.env.CI;
    terminal(false);
    stderr = [];
    vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
      stderr.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreTerminal();
    setNonInteractive(false);
    for (const [name, value] of [
      ["NEXTLY_ACCEPT_DATA_LOSS", saved.consent],
      ["CI", saved.ci],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("answers from the configuration alone when retention is switched off, opening no database", () => {
    const [operation] = WEBHOOKS_OPERATIONS;
    const off = operation?.switchedOff?.({
      webhookRetention: null,
    } as never);
    expect(off).toMatchObject({ retention: "off" });
    expect(
      operation?.text?.(off as never, { color: false, again: [] })
    ).toEqual(["Webhook retention is disabled (webhooks.retention = false)."]);
    // On: no answer, so the database is opened.
    expect(
      operation?.switchedOff?.({ webhookRetention: POLICY } as never)
    ).toBeUndefined();
  });

  describe("the data-loss consent, in its release of grace", () => {
    it.each([
      ["with no terminal", () => terminal(false)],
      [
        "with CI set at a terminal",
        () => {
          terminal(true);
          process.env.CI = "true";
        },
      ],
      [
        "with --non-interactive at a terminal",
        () => {
          terminal(true);
          setNonInteractive(true);
        },
      ],
    ])(
      "deletes as before %s and no consent, saying the next release needs it",
      async (_case, arrange) => {
        arrange();
        const { outcome, said } = await run({});
        expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
        expect(confirm).not.toHaveBeenCalled();
        expect(deleted()).toBe(true);
        expect(said).toMatch(NEXT_RELEASE);
      }
    );

    it("deletes with --accept-data-loss, with no notice", async () => {
      const { outcome, said } = await run({ acceptDataLoss: true });
      expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
      expect(deleted()).toBe(true);
      expect(said).not.toMatch(NEXT_RELEASE);
    });

    it("deletes with NEXTLY_ACCEPT_DATA_LOSS, with no notice", async () => {
      process.env.NEXTLY_ACCEPT_DATA_LOSS = "1";
      const { outcome, said } = await run({});
      expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
      expect(deleted()).toBe(true);
      expect(said).not.toMatch(NEXT_RELEASE);
    });

    it.each([
      ["with no terminal", () => terminal(false)],
      ["at a terminal", () => terminal(true)],
    ])(
      "refuses a consent naming nextly_events alone %s, deleting nothing and naming nextly_webhook_deliveries",
      async (_case, arrange) => {
        arrange();
        const { outcome, error, said } = await run({
          acceptDataLoss: "nextly_events",
        });
        expect(outcome.exitCode).toBe(1);
        expect(confirm).not.toHaveBeenCalled();
        expect(deleted()).toBe(false);
        expect(error?.code).toBe("DATA_LOSS_CONSENT_NOT_COVERED");
        expect(`${error?.what ?? ""}\n${error?.next ?? ""}`).toContain(
          "nextly_webhook_deliveries"
        );
        expect(said).not.toMatch(NEXT_RELEASE);
      }
    );

    it("asks at a terminal, and deletes on yes", async () => {
      terminal(true);
      confirm.mockResolvedValueOnce(true);
      const { outcome } = await run({});
      expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(deleted()).toBe(true);
    });

    it("stops on a no at the terminal, deleting nothing and naming the consent", async () => {
      terminal(true);
      const { outcome, error } = await run({});
      expect(outcome.exitCode).toBe(1);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(deleted()).toBe(false);
      expect(error?.what).toContain("the deletion was not confirmed");
      expect(error?.next).toContain("--accept-data-loss");
    });

    it("takes no consent for a dry run, which deletes nothing and says what a pass would remove", async () => {
      terminal(true);
      const { outcome, said } = await run({}, { dryRun: true });
      expect(outcome).toMatchObject({ status: "planned", exitCode: 0 });
      expect(confirm).not.toHaveBeenCalled();
      expect(deleted()).toBe(false);
      expect(said).not.toMatch(NEXT_RELEASE);
      expect(outcome.plan?.steps[0]).toBe(
        "Would remove 2 webhook event(s), 1 audit event(s), and 4 terminal delivery row(s) across 3 batch(es)."
      );
      // A dry run records no system run: it changed nothing.
      expect(recorded.opened).toEqual([]);
    });
  });

  describe("the record a pass prints and keeps", () => {
    it("answers the counts per table and the cut-off of each kind of row", async () => {
      const before = Date.now();
      const { outcome } = await run({ acceptDataLoss: true });
      const result = outcome.result as {
        removed: unknown;
        olderThan: Record<string, string | null>;
      };
      expect(result.removed).toEqual({
        events: { webhook: 2, audit: 1 },
        deliveries: 4,
      });
      // Each cut-off is now less that kind's window.
      const deliveries = Date.parse(result.olderThan.deliveries ?? "");
      expect(deliveries).toBeGreaterThanOrEqual(
        before - POLICY.deliveriesMaxAgeMs
      );
      expect(deliveries).toBeLessThanOrEqual(
        Date.now() - POLICY.deliveriesMaxAgeMs
      );
    });

    it("records one system row per pass, counted per table, as the site's own work where no one ran it", async () => {
      await run({ acceptDataLoss: true });
      expect(recorded.opened).toEqual([
        expect.objectContaining({
          kind: "webhook-prune",
          actor: { kind: "system" },
        }),
      ]);
      expect(recorded.counts).toEqual([
        ["deleted", "nextly_webhook_deliveries", 4],
        ["deleted", "nextly_events", 3],
      ]);
      expect(recorded.finished).toEqual(["finished"]);
    });

    it("names the person it was held to in that row", async () => {
      await run({ acceptDataLoss: true }, { caller: ADA });
      expect(recorded.opened).toEqual([
        expect.objectContaining({
          kind: "webhook-prune",
          actor: { kind: "person", userId: "ada" },
        }),
      ]);
    });

    it("records a pass that failed as failed, and ends the run with 1", async () => {
      // The plan's read goes through; the pass that deletes fails.
      prunePass
        .mockImplementationOnce(async () => ({
          events: { webhook: 2, audit: 1 },
          deliveries: 4,
          batches: 3,
          truncated: false,
        }))
        .mockImplementationOnce(async () => {
          throw new Error("the database went away");
        });
      const { outcome } = await run({ acceptDataLoss: true });
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(recorded.finished).toEqual(["failed"]);
    });

    it("counts in a failed pass's row the rows its batches removed before it failed", async () => {
      // The plan's read goes through; the pass deletes one batch of deliveries, then fails.
      prunePass
        .mockImplementationOnce(async () => ({
          events: { webhook: 2, audit: 1 },
          deliveries: 4,
          batches: 3,
          truncated: false,
        }))
        .mockImplementationOnce(async (_deps, _policy, options) => {
          options?.onDeleted?.("nextly_webhook_deliveries", 4);
          throw new Error("the database went away");
        });
      const { outcome } = await run({ acceptDataLoss: true });
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(recorded.counts).toEqual([
        ["deleted", "nextly_webhook_deliveries", 4],
      ]);
      expect(recorded.finished).toEqual(["failed"]);
    });
  });
});
