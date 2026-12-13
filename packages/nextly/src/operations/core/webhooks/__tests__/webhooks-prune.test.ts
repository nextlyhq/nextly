/**
 * Unit coverage for `nextly webhooks prune`, the operation (old name `webhooks:prune`). The
 * pruning engine itself is covered by `domains/webhooks/prune.test.ts` and the retention
 * integration suite; here we pin the branches unique to the command: a disabled retention policy
 * removes nothing and says so, and a pass that deletes takes the data-loss consent, with this
 * release's grace for a run that cannot be asked. Its plan, which a dry run returns, is a dry
 * pass and asks nothing. Called as the run path calls them, on a site handed its database.
 *
 * @module operations/core/webhooks/__tests__/webhooks-prune.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setNonInteractive } from "../../../../domains/schema/migrate/can-prompt";
import type { OperationRunContext } from "../../../definition";
import { WEBHOOKS_OPERATIONS } from "../index";

const retention = vi.hoisted(() => ({
  policy: null as null | Record<string, unknown>,
}));
// The pass itself: what it was asked to do is read off its calls.
const prunePass = vi.hoisted(() =>
  vi.fn(async () => ({
    events: { webhook: 0, audit: 0 },
    deliveries: 0,
    batches: 0,
    truncated: false,
  }))
);
// The answer given at the terminal, and whether the question was asked.
const confirm = vi.hoisted(() => vi.fn(async () => false));

vi.mock("@clack/prompts", () => ({
  confirm,
  isCancel: () => false,
}));

// The site's database, and its configuration with the retention policy each test sets.
const database = vi.hoisted(() => ({ name: "the site's database" }));
vi.mock("../../site-database", () => ({
  siteDatabase: () => database,
  siteConfig: () => ({ webhookRetention: retention.policy }),
}));

vi.mock("../../../../domains/webhooks/prune", () => ({
  pruneWebhookData: prunePass,
}));

const op = WEBHOOKS_OPERATIONS[0];

/** A run on the person's machine, handed the site. */
const CONTEXT = {
  door: "local",
  access: { kind: "person", person: { id: "u-1", name: "Sara" } },
  site: { nextly: {} },
  plan: null,
} as unknown as OperationRunContext;

/**
 * Runs the operation as the run path runs it (its plan, for a dry run, else its run), with what
 * it says on the way and the lines a person then reads; its error, when it ends with one, is
 * returned rather than thrown.
 */
async function run(options: Record<string, unknown>) {
  const lines: string[] = [];
  const record = (...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "warn").mockImplementation(record);
  vi.spyOn(console, "error").mockImplementation(record);
  const { dryRun, ...input } = options;
  const failure = await (async () => {
    if (dryRun === true) {
      const plan = await op?.plan?.(CONTEXT, input);
      lines.push(...(plan?.steps ?? []));
      return undefined;
    }
    const result = await op?.run(CONTEXT, input);
    lines.push(...(op?.text?.(result, { color: false, again: [] }) ?? []));
    return undefined;
  })().catch(
    (error: unknown) => error as { code?: string; what?: string; next?: string }
  );
  return { failure, output: lines.join("\n") };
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

describe("nextly webhooks prune", () => {
  let saved: { consent?: string; ci?: string };

  beforeEach(() => {
    vi.clearAllMocks();
    retention.policy = null;
    saved = {
      consent: process.env.NEXTLY_ACCEPT_DATA_LOSS,
      ci: process.env.CI,
    };
    delete process.env.NEXTLY_ACCEPT_DATA_LOSS;
    delete process.env.CI;
    terminal(false);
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

  it("removes nothing and says so when retention is disabled", async () => {
    const { output } = await run({});

    expect(prunePass).not.toHaveBeenCalled();
    expect(output).toContain("disabled");
  });

  describe("the data-loss consent, in its release of grace", () => {
    beforeEach(() => {
      retention.policy = { maxBatchesPerRun: 1 };
    });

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
        const { failure, output } = await run({});
        expect(failure).toBeUndefined();
        expect(confirm).not.toHaveBeenCalled();
        expect(deleted()).toBe(true);
        expect(output).toMatch(NEXT_RELEASE);
      }
    );

    it("deletes with --accept-data-loss, with no notice", async () => {
      const { failure, output } = await run({ acceptDataLoss: true });
      expect(failure).toBeUndefined();
      expect(deleted()).toBe(true);
      expect(output).not.toMatch(NEXT_RELEASE);
    });

    it("deletes with NEXTLY_ACCEPT_DATA_LOSS, with no notice", async () => {
      process.env.NEXTLY_ACCEPT_DATA_LOSS = "1";
      const { failure, output } = await run({});
      expect(failure).toBeUndefined();
      expect(deleted()).toBe(true);
      expect(output).not.toMatch(NEXT_RELEASE);
    });

    it.each([
      ["with no terminal", () => terminal(false)],
      ["at a terminal", () => terminal(true)],
    ])(
      "refuses a consent naming nextly_events alone %s, deleting nothing and naming nextly_webhook_deliveries",
      async (_case, arrange) => {
        arrange();
        const { failure, output } = await run({
          acceptDataLoss: "nextly_events",
        });
        expect(confirm).not.toHaveBeenCalled();
        expect(deleted()).toBe(false);
        expect(failure?.code).toBe("DATA_LOSS_CONSENT_NOT_COVERED");
        expect(`${failure?.what ?? ""}\n${failure?.next ?? ""}`).toContain(
          "nextly_webhook_deliveries"
        );
        expect(output).not.toMatch(NEXT_RELEASE);
      }
    );

    it("asks at a terminal, and deletes on yes", async () => {
      terminal(true);
      confirm.mockResolvedValueOnce(true);
      const { failure } = await run({});
      expect(failure).toBeUndefined();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(deleted()).toBe(true);
    });

    it("stops on a no at the terminal, deleting nothing and naming the consent", async () => {
      terminal(true);
      const { failure } = await run({});
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(deleted()).toBe(false);
      expect(failure?.what).toContain("the deletion was not confirmed");
      expect(failure?.next).toContain("--accept-data-loss");
    });

    it("takes no consent for a dry run, which deletes nothing", async () => {
      terminal(true);
      const { failure, output } = await run({ dryRun: true });
      expect(failure).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
      expect(deleted()).toBe(false);
      expect(output).not.toMatch(NEXT_RELEASE);
      // A dry pass, named as what a pass would remove.
      expect(prunePass).toHaveBeenCalledWith(
        expect.objectContaining({ adapter: database }),
        retention.policy,
        { dryRun: true }
      );
      expect(output).toContain("Remove 0 webhook event(s)");
    });
  });
});
