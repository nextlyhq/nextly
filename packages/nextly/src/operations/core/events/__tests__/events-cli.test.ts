/**
 * `nextly events list|abandon` through the real program and the run path, and the old name
 * `nextly events report`: the text a person reads, the one document under `--json`, each exit
 * code the group ends with, and the old name running the new command with one notice on standard
 * error and nothing extra on standard output, hidden from help.
 *
 * What the run reaches beyond the run path is stood in for: the configuration, the database, the
 * site's start, the person the command line acts as (holding the permissions each test gives), and
 * the deliveries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createProgram } from "../../../../cli/program";
import { runProgram } from "../../__tests__/run-program";

const held = vi.hoisted(() => ({ permissions: new Set<string>() }));
const stand = vi.hoisted(() => ({ disconnect: async () => {} }));

vi.mock("../../../../cli/utils/config-loader", () => ({
  loadConfig: async () => ({
    config: {},
    appConfig: {},
    pluginConsent: {},
    projectRoot: process.cwd(),
  }),
}));
vi.mock("../../../../cli/utils/adapter", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../../cli/utils/adapter")>()),
  createCliAdapter: async () => stand,
  openDryRunAdapter: async () => stand,
}));
vi.mock("../../../../cli/commands/plugin-hook-boot", () => ({
  withBootedPlugins: async (
    _inputs: unknown,
    _cause: unknown,
    work: (contextOf: () => undefined) => Promise<unknown>
  ) => ({ value: await work(() => undefined), handlersFinished: true }),
}));
vi.mock("../../../run/local-door", () => ({
  localCaller: () => ({
    kind: "person",
    person: { id: "u-1", name: "Sara" },
    holds: async (permission: string) => held.permissions.has(permission),
    isSuperAdmin: async () => false,
  }),
}));
vi.mock("../../../run/local-site", () => ({
  LOCAL_SITE: { forAccess: () => ({ nextly: {} }) },
}));
vi.mock("../../../run/activity", () => ({
  SITE_ACTIVITY_LOG: { record: async () => {} },
}));
vi.mock("../../site-database", () => ({ siteDatabase: () => stand }));
// Every run here is a person's at a terminal: no agent hint on standard error.
vi.mock("@nextlyhq/telemetry", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/telemetry")>()),
  detectAgent: () => ({ run_by: "person" }),
}));

const abandon = vi.hoisted(() =>
  vi.fn(
    async (
      _db: unknown,
      selector: { deliveryId?: string; subscriber?: string },
      _options?: { dryRun?: boolean }
    ) => {
      if (
        (selector.deliveryId === undefined) ===
        (selector.subscriber === undefined)
      ) {
        // The service's own refusal of a selector naming neither, or both.
        const { NextlyError } = await import("../../../../errors/nextly-error");
        throw NextlyError.invalidInput({
          message:
            "Name the deliveries to abandon by a delivery id or by a subscriber, and only one of the two.",
        });
      }
      return [
        {
          id: selector.deliveryId ?? "d-1",
          eventId: "e-1",
          subscriber: "@acme/loyalty:award",
          status: "held",
        },
      ];
    }
  )
);
vi.mock("../../../../domains/plugin-events/abandon", () => ({
  abandonDurableDeliveries: abandon,
}));
vi.mock("../../../../domains/plugin-events/report", () => ({
  reportStuckDeliveries: async () => [
    {
      id: "d-2",
      eventId: "e-2",
      subscriber: "@acme/email:receipt",
      status: "failed",
      attemptCount: 10,
      lastError: "the address is refused",
    },
  ],
}));

beforeEach(() => {
  held.permissions = new Set(["manage-background-jobs"]);
  abandon.mockClear();
  vi.stubEnv("DATABASE_URL", "file:./events-cli.db");
  vi.stubEnv("DB_DIALECT", "sqlite");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** The lines of `text`, blank ones left out. */
const lines = (text: string) => text.split("\n").filter(line => line !== "");

describe("nextly events list", () => {
  it("prints the deliveries as a table with a count: exit 0", async () => {
    const run = await runProgram(["events", "list"]);
    expect(run.code).toBe(0);
    const out = lines(run.stdout);
    expect(out[0]).toMatch(/^Delivery +Event +Subscriber/);
    expect(out).toContain("1 of 1.");
  });

  it("writes one parseable document under --json, and nothing else", async () => {
    const run = await runProgram(["events", "list", "--json"]);
    expect(run.code, run.stdout + run.stderr).toBe(0);
    expect(lines(run.stdout)).toHaveLength(1);
    expect(JSON.parse(run.stdout)).toMatchObject({
      schema: "nextly.events.list/1",
      command: "events list",
      operation: "events.list",
      ok: true,
      result: { total: 1, next: null },
    });
  });

  it("refuses a person without manage-background-jobs, naming it: exit 2", async () => {
    held.permissions = new Set();
    const run = await runProgram(["events", "list", "--json"]);
    expect(run.code).toBe(2);
    const document = JSON.parse(run.stdout) as {
      errors: { message: string }[];
    };
    expect(JSON.stringify(document.errors)).toContain("manage-background-jobs");
  });
});

describe("nextly events report, the old name", () => {
  it("runs events list, with one notice on standard error naming the new form and its release", async () => {
    const now = await runProgram(["events", "list", "--json"]);
    const old = await runProgram(["events", "report", "--json"]);
    expect(old.code).toBe(0);
    // Nothing extra on standard output: the same one document as the new name's.
    expect(lines(old.stdout)).toHaveLength(1);
    expect(JSON.parse(old.stdout)).toEqual(JSON.parse(now.stdout));
    const notices = lines(old.stderr).filter(line => line.includes("is now"));
    expect(notices).toEqual([
      '"nextly events report" is now "nextly events list". The old name may stop working from 0.0.2-beta.0.',
    ]);
    // The new name writes no such notice.
    expect(now.stderr).not.toContain("is now");
  });

  it("is hidden from the group's help", () => {
    const events = createProgram().commands.find(c => c.name() === "events");
    const help = events?.helpInformation() ?? "";
    expect(help).toContain("list");
    expect(help).not.toContain("report");
  });
});

describe("nextly events abandon", () => {
  it("takes the delivery as a word after the command, as before: exit 0", async () => {
    const run = await runProgram(["events", "abandon", "d-9"]);
    expect(run.code).toBe(0);
    expect(abandon).toHaveBeenCalledWith(stand, {
      deliveryId: "d-9",
      subscriber: undefined,
    });
    expect(lines(run.stdout)).toEqual([
      "Abandoned delivery d-9 to @acme/loyalty:award.",
    ]);
  });

  it("a dry run abandons nothing and names its plan", async () => {
    const run = await runProgram([
      "events",
      "abandon",
      "--subscriber",
      "@acme/loyalty:award",
      "--dry-run",
    ]);
    expect(run.code).toBe(0);
    expect(abandon.mock.calls.map(call => call[2])).toEqual([{ dryRun: true }]);
    expect(run.stdout).toContain("Dry run: nothing was changed.");
    expect(run.stdout).toContain(
      "Abandon delivery d-1 to @acme/loyalty:award (held)"
    );
  });

  it("refuses naming neither a delivery nor a subscriber, as could not run: exit 1", async () => {
    const run = await runProgram(["events", "abandon", "--json"]);
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: false, exitCode: 1 });
  });
});
